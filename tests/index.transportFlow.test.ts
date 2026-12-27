import type { TargetInstanceConfig } from '@/types/transport'

import {
  confirm,
  fetchSyncPost,
  hideMessage,
  showMessage,
} from 'siyuan'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import * as mainModule from '@/main'
import * as attributeViewService from '@/services/attributeViewService'
import { TransportService } from '@/services/transportService'

// 插件入口依赖 `siyuan` 宿主模块：Plugin 基类、Dialog、showMessage 等均为宿主提供
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(),
  showMessage: vi.fn(() => 'transport-progress-mock'),
  hideMessage: vi.fn(),
  confirm: vi.fn(),
  getFrontend: vi.fn(() => 'desktop'),
  // 插件基类的数据持久化方法（savePluginConfig/loadPluginConfig 依赖）
  Plugin: class Plugin {
    async saveData(_storageName?: string, _data?: any): Promise<void> {}
    async loadData(_storageName?: string): Promise<any> {
      return null
    }

    async removeData(_storageName?: string): Promise<void> {}
  },
  Dialog: class {
    element: HTMLElement
    constructor(options: any) {
      this.element = document.createElement('div')
      this.element.innerHTML = options?.content || ''
    }

    destroy() {}
  },
}))

const mockedShow = vi.mocked(showMessage)
const mockedHide = vi.mocked(hideMessage)
const mockedConfirm = vi.mocked(confirm)
const mockedKernelPost = vi.mocked(fetchSyncPost)

const URLS = {
  exportSY: '/api/export/exportSY',
  exportSYs: '/api/export/exportSYs',
  importSY: '/api/import/importSY',
  sql: '/api/query/sql',
  getIDs: '/api/filetree/getIDsByHPath',
  moveDocs: '/api/filetree/moveDocsByID',
  reloadTree: '/api/ui/reloadFiletree',
  pushMsg: '/api/notification/pushMsg',
}

function makeConfig(overrides: Partial<TargetInstanceConfig> = {}): TargetInstanceConfig {
  return {
    targetName: '测试实例',
    autoDetect: false,
    targetUrl: 'http://127.0.0.1:6806',
    apiToken: '',
    targetNotebookId: 'nb1',
    targetNotebookName: '笔记一',
    targetPath: '/',
    autoReloadTree: true,
    remoteNotify: true,
    ...overrides,
  }
}

/** 与编排测试相同的按 URL 分发 fetch 桩 */
function stubFetch(handler: (url: string, body: any) => any) {
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = String(input)
    let body: any = null
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    const result = handler(url, body)
    if (result && typeof result === 'object' && 'ok' in result) {
      return result
    }
    return {
      ok: true,
      status: 200,
      json: async () => result,
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function zipResponse() {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob(['fake-zip-bytes']),
  }
}

/** 单篇 happy path 内核 + 网络桩：标题 SQL / exportSY / 目标端轮询 / 导入 / 联动 */
function stubSingleDocHappyPath() {
  mockedKernelPost.mockImplementation(async (url: string, data: any) => {
    if (url === URLS.sql) {
      const stmt: string = data?.stmt || ''
      if (stmt.includes("id = 'doc1'") || stmt.includes("id='doc1'")) {
        return {
          code: 0,
          msg: '',
          data: [{ content: 'T1' }],
        }
      }
      return {
        code: 0,
        msg: '',
        data: [{ content: 'T1' }],
      }
    }
    if (url === URLS.exportSY) {
      return {
        code: 0,
        msg: '',
        data: { zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' },
      }
    }
    return {
      code: -1,
      msg: `unexpected kernel call: ${url}`,
      data: null,
    }
  })
  return stubFetch((url, body) => {
    if (url.includes(URLS.sql)) {
      if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
        return {
          code: 0,
          msg: '',
          data: [{
            id: 'new1',
            hpath: '/T1',
          }],
        }
      }
      return {
        code: 0,
        msg: '',
        data: [],
      }
    }
    if (url.includes(URLS.importSY)) {
      return {
        code: 0,
        msg: '',
        data: null,
      }
    }
    if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) {
      return {
        code: 0,
        msg: '',
        data: null,
      }
    }
    if (url.includes('/tmp/export')) return zipResponse()
    return {
      code: -1,
      msg: `unexpected fetch: ${url}`,
      data: null,
    }
  })
}

/** 多篇 happy path 桩（源端标题按文档 ID 检索；目标路径 /A 已存在） */
function stubBatchHappyPath() {
  mockedKernelPost.mockImplementation(async (url: string, data: any) => {
    if (url === URLS.sql) {
      const stmt: string = data?.stmt || ''
      const content = stmt.includes("'d1'") ? 'T1' : 'T2'
      return {
        code: 0,
        msg: '',
        data: [{ content }],
      }
    }
    if (url === URLS.exportSYs) {
      return {
        code: 0,
        msg: '',
        data: { zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' },
      }
    }
    return {
      code: -1,
      msg: `unexpected kernel call: ${url}`,
      data: null,
    }
  })
  return stubFetch((url, body) => {
    if (url.includes(URLS.sql)) {
      const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
      if (stmt.includes('hpath')) {
        return {
          code: 0,
          msg: '',
          data: stmt.includes("'T1'")
            ? [{
                id: 'n1',
                hpath: '/T1',
              }]
            : [{
                id: 'n2',
                hpath: '/T2',
              }],
        }
      }
      return {
        code: 0,
        msg: '',
        data: [],
      }
    }
    if (url.includes(URLS.getIDs)) {
      return {
        code: 0,
        msg: '',
        data: ['idA'],
      }
    }
    if (url.includes(URLS.importSY)) {
      return {
        code: 0,
        msg: '',
        data: null,
      }
    }
    if (url.includes(URLS.moveDocs)) {
      return {
        code: 0,
        msg: '',
        data: null,
      }
    }
    if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) {
      return {
        code: 0,
        msg: '',
        data: null,
      }
    }
    if (url.includes('/tmp/export')) return zipResponse()
    return {
      code: -1,
      msg: `unexpected fetch: ${url}`,
      data: null,
    }
  })
}

async function makePlugin(config: TargetInstanceConfig) {
  const { default: PluginClass } = await import('@/index')
  const plugin = new PluginClass() as any
  plugin.config = config
  return plugin
}

beforeEach(() => {
  document.body.innerHTML = ''
  window.happyDOM?.setURL('http://127.0.0.1:6806')
  mockedShow.mockClear()
  mockedHide.mockClear()
  mockedConfirm.mockReset()
  mockedKernelPost.mockReset()
  // 编排幂等记录为模块级状态，每个用例前重置
  TransportService.resetImportAttempts()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('插件传送编排（RF-004 入口层）', () => {
  it('transportCurrentDoc：无活动文档时提示且不触发传送', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()

    await plugin.transportCurrentDoc()

    expect(mockedShow).toHaveBeenCalledWith('未检测到当前活动的文档编辑器', 3000, 'info')
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.exportSY, expect.anything())
  })

  it('transportCurrentDoc：命令上下文中的文档被传送（高置信度不弹确认）', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()

    const context = { protyle: { block: { rootID: 'doc1' } } }
    await plugin.transportCurrentDoc(context)

    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSY, { id: 'doc1' })
    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
    expect(successCall?.[0]).toContain('文档《T1》已成功传送至 测试实例')
    expect(successCall?.[0]).toContain('保存位置: 笔记一/T1')
    expect(successCall?.[1]).toBe(6000)
    // 进度消息已通过 hideMessage 可靠关闭
    expect(mockedHide).toHaveBeenCalledWith(expect.stringMatching(/^transport-progress/))
    // 高置信度解析不触发确认弹窗
    expect(mockedConfirm).not.toHaveBeenCalled()
  })

  it('transportCurrentDoc：低置信度兜底命中时先确认再传送（SM-18）', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()
    // 仅存在全局 protyle（无激活窗口标记）：走低优先级兜底
    document.body.innerHTML = '<div class="protyle"><span data-doc-id="doc1"></span></div>'
    mockedKernelPost.mockImplementation(async (url: string, _data: any) => {
      if (url === URLS.sql) {
        return {
          code: 0,
          msg: '',
          data: [{ content: 'T1' }],
        }
      }
      if (url === URLS.exportSY) {
        return {
          code: 0,
          msg: '',
          data: { zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' },
        }
      }
      return {
        code: -1,
        msg: `unexpected kernel call: ${url}`,
        data: null,
      }
    })
    mockedConfirm.mockImplementation((_title, _text, onConfirm) => {
      onConfirm?.({} as any)
    })

    await plugin.transportCurrentDoc()

    // 确认弹窗展示解析到的文档标题，确认后完成传送
    expect(mockedConfirm).toHaveBeenCalledTimes(1)
    expect(String(mockedConfirm.mock.calls[0][1])).toContain('《T1》')
    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSY, { id: 'doc1' })
    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
    expect(successCall).toBeTruthy()
  })

  it('transportCurrentDoc：低置信度兜底确认取消时不传送', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()
    document.body.innerHTML = '<div class="protyle"><span data-doc-id="doc1"></span></div>'
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.sql) {
        return {
          code: 0,
          msg: '',
          data: [{ content: 'T1' }],
        }
      }
      return {
        code: -1,
        msg: `unexpected kernel call: ${url}`,
        data: null,
      }
    })
    mockedConfirm.mockImplementation((_title, _text, _onConfirm, onCancel) => {
      onCancel?.({} as any)
    })

    await plugin.transportCurrentDoc()

    expect(mockedConfirm).toHaveBeenCalledTimes(1)
    expect(mockedShow).toHaveBeenCalledWith('已取消传送', 3000, 'info')
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.exportSY, expect.anything())
  })

  it('handleTransportDoc：进度提示 → 成功提示 → 关闭进度消息', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()

    await plugin.handleTransportDoc('doc1')

    const progressCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('正在传送'))
    expect(progressCall?.[0]).toContain('[传送门] 正在传送《T1》至测试实例')
    expect(progressCall?.[0]).toContain('(笔记一)')
    expect(progressCall?.[1]).toBe(-1)
    // 进度消息携带稳定 messageId，供原地更新与可靠关闭
    expect(progressCall?.[3]).toMatch(/^transport-progress/)

    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
    expect(successCall?.[1]).toBe(6000)
    expect(mockedHide).toHaveBeenCalledWith(expect.stringMatching(/^transport-progress/))
  })

  it('handleTransportDoc：执行失败时错误提示且仍关闭进度消息', async () => {
    const plugin = await makePlugin(makeConfig())
    mockedKernelPost.mockResolvedValue({
      code: -1,
      msg: 'export boom',
      data: null,
    })
    stubFetch(() => ({
      code: 0,
      msg: '',
      data: [],
    }))

    await plugin.handleTransportDoc('doc1')

    const errorCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('传送失败'))
    expect(errorCall?.[0]).toContain('✗ [传送门] 传送失败: 导出文档失败: export boom')
    expect(errorCall?.[2]).toBe('error')
    expect(mockedHide).toHaveBeenCalledWith(expect.stringMatching(/^transport-progress/))
  })

  it('handleTransportDocs：多篇批量成功提示包含篇数与位置，进度消息原地更新', async () => {
    const plugin = await makePlugin(makeConfig({ targetPath: '/A' }))
    stubBatchHappyPath()

    await plugin.handleTransportDocs(['d1', 'd2'])

    const progressCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('正在批量传送'))
    expect(progressCall?.[0]).toContain('[传送门] 正在批量传送 2 篇文档至测试实例')

    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功批量传送'))
    expect(successCall?.[0]).toContain('已成功批量传送 2 篇文档至 测试实例')
    expect(successCall?.[0]).toContain('保存位置: 笔记一/A')
    expect(mockedHide).toHaveBeenCalledWith(expect.stringMatching(/^transport-progress/))
    // 编排过程中的进度更新复用同一 messageId（原地更新同一消息元素）
    const progressUpdates = mockedShow.mock.calls.filter(
      ([, timeout, , messageId]) => timeout === -1 && typeof messageId === 'string' && messageId.startsWith('transport-progress'),
    )
    expect(progressUpdates.length).toBeGreaterThan(1)
  })

  it('未完成配置时直观引导并打开设置面板，不触发传送', async () => {
    const plugin = await makePlugin(makeConfig({ targetUrl: '' }))
    stubSingleDocHappyPath()

    await plugin.handleTransportDoc('doc1')

    expect(mockedShow).toHaveBeenCalledWith(
      '传送门尚未完成设置，请先配置目标实例地址及目标笔记本',
      5000,
      'error',
    )
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.exportSY, expect.anything())
  })
})

describe('配置治理与自动重探测（SM-09/SM-10/SM-11）', () => {
  it('savePluginConfig：先落盘成功再更新内存并写入 revision', async () => {
    const plugin = await makePlugin(makeConfig({ targetUrl: 'http://127.0.0.1:6806' }))
    const saveDataSpy = vi.spyOn(plugin, 'saveData').mockResolvedValue(undefined)

    await plugin.savePluginConfig(makeConfig({ targetUrl: 'http://127.0.0.1:6807' }), true)

    expect(saveDataSpy).toHaveBeenCalledTimes(1)
    expect(plugin.config.targetUrl).toBe('http://127.0.0.1:6807')
    expect(typeof plugin.config.revision).toBe('number')
  })

  it('savePluginConfig：落盘失败时内存配置保持不变（不产生内存-磁盘分叉）', async () => {
    const plugin = await makePlugin(makeConfig({ targetUrl: 'http://127.0.0.1:6806' }))
    vi.spyOn(plugin, 'saveData').mockRejectedValue(new Error('disk error'))

    await expect(
      plugin.savePluginConfig(makeConfig({ targetUrl: 'http://127.0.0.1:6807' }), true),
    ).rejects.toThrow('disk error')

    expect(plugin.config.targetUrl).toBe('http://127.0.0.1:6806')
    expect(plugin.config.revision).toBeUndefined()
  })

  it('loadPluginConfig：拒绝比内存更旧的磁盘快照（旧同步回退防护）', async () => {
    const plugin = await makePlugin(makeConfig({
      targetUrl: 'http://memory:6806',
      revision: 2000,
    }))
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      ...makeConfig({ targetUrl: 'http://stale-sync:6806' }),
      revision: 1000,
    })

    await plugin.onDataChanged('sync')

    expect(plugin.config.targetUrl).toBe('http://memory:6806')
  })

  it('loadPluginConfig：磁盘 revision 更新时接受新快照', async () => {
    const plugin = await makePlugin(makeConfig({
      targetUrl: 'http://memory:6806',
      revision: 1000,
    }))
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      ...makeConfig({ targetUrl: 'http://newer-sync:6806' }),
      revision: 2000,
    })

    await plugin.onDataChanged('sync')

    expect(plugin.config.targetUrl).toBe('http://newer-sync:6806')
  })

  it('loadPluginConfig：无 revision 的磁盘配置（手动编辑/旧版本）总是接受', async () => {
    const plugin = await makePlugin(makeConfig({
      targetUrl: 'http://memory:6806',
      revision: 2000,
    }))
    vi.spyOn(plugin, 'loadData').mockResolvedValue(makeConfig({ targetUrl: 'http://manual:6806' }))

    await plugin.onDataChanged('sync')

    expect(plugin.config.targetUrl).toBe('http://manual:6806')
  })

  it('自动重探测切换目标实例后，重试提示包含切换来源', async () => {
    const plugin = await makePlugin(makeConfig({
      autoDetect: true,
      targetUrl: 'http://127.0.0.1:6806',
    }))
    let exportCalls = 0
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        exportCalls += 1
        if (exportCalls === 1) {
          return {
            code: -1,
            msg: 'export boom',
            data: null,
          }
        }
        return {
          code: 0,
          msg: '',
          data: { zip: 'http://127.0.0.1:6807/tmp/export-doc1.zip' },
        }
      }
      return {
        code: -1,
        msg: `unexpected kernel call: ${url}`,
        data: null,
      }
    })
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return {
            code: 0,
            msg: '',
            data: [{
              id: 'new1',
              hpath: '/T1',
            }],
          }
        }
        return {
          code: 0,
          msg: '',
          data: [],
        }
      }
      if (url.includes(URLS.importSY)) {
        return {
          code: 0,
          msg: '',
          data: null,
        }
      }
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) {
        return {
          code: 0,
          msg: '',
          data: null,
        }
      }
      if (url.includes('/tmp/export')) return zipResponse()
      return {
        code: -1,
        msg: `unexpected fetch: ${url}`,
        data: null,
      }
    })
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances').mockResolvedValue([
      {
        url: 'http://127.0.0.1:6807',
        needToken: false,
        isLocal: true,
      },
    ])
    const notebooksSpy = vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([
      {
        id: 'nb1',
        name: '笔记一',
        closed: false,
      },
    ])

    try {
      await plugin.handleTransportDoc('doc1')

      // 重探测切换实例并持久化；重试发送成功
      expect(plugin.config.targetUrl).toBe('http://127.0.0.1:6807')
      expect(exportCalls).toBe(2)
      const switchMsg = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已更新目标实例为'))
      expect(switchMsg?.[0]).toContain('已从 http://127.0.0.1:6806 切换')
      const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
      expect(successCall).toBeTruthy()
    } finally {
      discoverSpy.mockRestore()
      notebooksSpy.mockRestore()
    }
  })

  it('重探测目标实例缺少原笔记本时切换到第一个可用并明确提示', async () => {
    const plugin = await makePlugin(makeConfig({
      autoDetect: true,
      targetUrl: 'http://127.0.0.1:6806',
    }))
    let exportCalls = 0
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        exportCalls += 1
        if (exportCalls === 1) {
          return {
            code: -1,
            msg: 'export boom',
            data: null,
          }
        }
        return {
          code: 0,
          msg: '',
          data: { zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' },
        }
      }
      return {
        code: -1,
        msg: `unexpected kernel call: ${url}`,
        data: null,
      }
    })
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return {
            code: 0,
            msg: '',
            data: [{
              id: 'new1',
              hpath: '/T1',
            }],
          }
        }
        return {
          code: 0,
          msg: '',
          data: [],
        }
      }
      if (url.includes(URLS.importSY)) {
        return {
          code: 0,
          msg: '',
          data: null,
        }
      }
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) {
        return {
          code: 0,
          msg: '',
          data: null,
        }
      }
      if (url.includes('/tmp/export')) return zipResponse()
      return {
        code: -1,
        msg: `unexpected fetch: ${url}`,
        data: null,
      }
    })
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances').mockResolvedValue([
      {
        url: 'http://127.0.0.1:6806',
        needToken: false,
        isLocal: true,
      },
    ])
    // 目标实例上只有另一个笔记本
    const notebooksSpy = vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([
      {
        id: 'nb9',
        name: '备用库',
        closed: false,
      },
    ])

    try {
      await plugin.handleTransportDoc('doc1')

      expect(plugin.config.targetNotebookId).toBe('nb9')
      expect(plugin.config.targetNotebookName).toBe('备用库')
      const switchMsg = mockedShow.mock.calls.find(([msg]) => String(msg).includes('目标实例中未找到原笔记本'))
      expect(switchMsg?.[0]).toContain('已切换为「备用库」')
    } finally {
      discoverSpy.mockRestore()
      notebooksSpy.mockRestore()
    }
  })

  it('onLayoutReady：autoDetect 开启且原地址仍存活时，不触发全量重探测', async () => {
    const plugin = await makePlugin(makeConfig({
      autoDetect: true,
      targetUrl: 'http://127.0.0.1:6806',
    }))
    const checkSpy = vi.spyOn(TransportService, 'checkIsSiyuanInstance').mockResolvedValue({
      url: 'http://127.0.0.1:6806',
      needToken: false,
      isLocal: true,
    })
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances')

    try {
      await plugin.onLayoutReady()
      await Promise.resolve()
      await Promise.resolve()

      expect(checkSpy).toHaveBeenCalledWith('http://127.0.0.1:6806', 800)
      expect(discoverSpy).not.toHaveBeenCalled()
    } finally {
      checkSpy.mockRestore()
      discoverSpy.mockRestore()
    }
  })

  it('onLayoutReady：autoDetect 开启且原地址不可达时，后台自动探测并更新端口', async () => {
    const plugin = await makePlugin(makeConfig({
      autoDetect: true,
      targetUrl: 'http://127.0.0.1:8597',
    }))
    const checkSpy = vi.spyOn(TransportService, 'checkIsSiyuanInstance').mockResolvedValue(null)
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances').mockResolvedValue([
      {
        url: 'http://127.0.0.1:8538',
        needToken: true,
        isLocal: true,
      },
    ])
    const notebooksSpy = vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([
      {
        id: 'nb1',
        name: '笔记一',
        closed: false,
      },
    ])

    try {
      await plugin.onLayoutReady()
      // 等待后台 promise 链执行完毕
      await vi.waitFor(() => {
        expect(plugin.config.targetUrl).toBe('http://127.0.0.1:8538')
      })

      expect(checkSpy).toHaveBeenCalledWith('http://127.0.0.1:8597', 800)
      expect(discoverSpy).toHaveBeenCalledTimes(1)
    } finally {
      checkSpy.mockRestore()
      discoverSpy.mockRestore()
      notebooksSpy.mockRestore()
    }
  })

  it('prepareAttributeViewSync：重探测切换目标实例后跳过旧 targetAvId 覆盖并给出提示（RF-011）', async () => {
    const plugin = await makePlugin(makeConfig({
      autoDetect: true,
      targetUrl: 'http://127.0.0.1:6806',
      targetNotebookId: 'nb1',
    }))

    const collectSpy = vi.spyOn(attributeViewService, 'collectDocAttributeViewIds').mockResolvedValue({
      directAvIds: ['20240101120000-src0001'],
      allAvIds: ['20240101120000-src0001'],
      rawJsonMap: new Map(),
      summaryMap: new Map([
        ['20240101120000-src0001', {
          id: '20240101120000-src0001',
          name: '清单',
          fields: [],
          views: [],
          rowCount: 1,
          relationAvIds: [],
        }],
      ]),
      encryptedRestricted: false,
    })
    const detectSpy = vi.spyOn(attributeViewService, 'detectAttributeViewConflicts').mockResolvedValue([
      {
        sourceAvId: '20240101120000-src0001',
        source: {
          id: '20240101120000-src0001',
          name: '清单',
          fields: [],
          views: [],
          rowCount: 1,
          relationAvIds: [],
        },
        candidates: [{
          target: {
            id: '20240102120000-tgt0002',
            name: '清单',
            fields: [],
            views: [],
            rowCount: 1,
            relationAvIds: [],
          },
          matchReason: 'name',
          diff: {
            addedFields: [],
            removedFields: [],
            changedFields: [],
            rowCountDelta: 0,
            viewCountDelta: 0,
          },
        }],
        isDirect: true,
      },
    ])
    const dialogSpy = vi.spyOn(mainModule, 'openAttributeViewConflictDialog').mockResolvedValue({
      '20240101120000-src0001': {
        action: 'overwrite',
        targetAvId: '20240102120000-tgt0002',
      },
    })
    const applySpy = vi.spyOn(attributeViewService, 'applyAttributeViewOverwrites').mockResolvedValue({
      overwrittenCount: 1,
      copiedCount: 0,
      backupPaths: [],
      warnings: [],
    })

    try {
      const avPlan = await (plugin as any).prepareAttributeViewSync(['doc1'])
      expect(avPlan.cancelled).toBe(false)
      expect(typeof avPlan.onAfterImport).toBe('function')

      // 模拟自动重探测切换了目标实例
      plugin.config = {
        ...plugin.config,
        targetUrl: 'http://127.0.0.1:9999',
      }
      await avPlan.onAfterImport(['imported1'])

      expect(applySpy).not.toHaveBeenCalled()
      expect(avPlan.getSummarySuffix()).toContain('目标实例或笔记本已变更')
    } finally {
      collectSpy.mockRestore()
      detectSpy.mockRestore()
      dialogSpy.mockRestore()
      applySpy.mockRestore()
    }
  })
})
