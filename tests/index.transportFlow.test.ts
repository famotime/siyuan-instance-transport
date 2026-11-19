import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 插件入口依赖 `siyuan` 宿主模块：Plugin 基类、Dialog、showMessage 等均为宿主提供
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(),
  showMessage: vi.fn(() => 123),
  getFrontend: vi.fn(() => 'desktop'),
  Plugin: class Plugin {},
  Dialog: class {
    element: HTMLElement
    constructor(options: any) {
      this.element = document.createElement('div')
      this.element.innerHTML = options?.content || ''
    }

    destroy() {}
  },
}))

import { fetchSyncPost, showMessage } from 'siyuan'
import InstanceTransportPlugin from '@/index'
import type { TargetInstanceConfig } from '@/types/transport'

const mockedShow = vi.mocked(showMessage)
const mockedKernelPost = vi.mocked(fetchSyncPost)

const URLS = {
  exportSY: '/api/export/exportSY',
  exportSYs: '/api/export/exportSYs',
  importSY: '/api/import/importSY',
  sql: '/api/query/sql',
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
    return { ok: true, status: 200, json: async () => result }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function zipResponse() {
  return { ok: true, status: 200, blob: async () => new Blob(['fake-zip-bytes']) }
}

/** 单篇 happy path 内核 + 网络桩：标题 SQL / exportSY / 目标端轮询 / 导入 / 联动 */
function stubSingleDocHappyPath() {
  mockedKernelPost.mockImplementation(async (url: string, data: any) => {
    if (url === URLS.sql) {
      const stmt: string = data?.stmt || ''
      if (stmt.includes("id = 'doc1'") || stmt.includes("id='doc1'")) {
        return { code: 0, msg: '', data: [{ content: 'T1' }] }
      }
      return { code: 0, msg: '', data: [{ content: 'T1' }] }
    }
    if (url === URLS.exportSY) {
      return { code: 0, msg: '', data: { zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' } }
    }
    return { code: -1, msg: `unexpected kernel call: ${url}`, data: null }
  })
  return stubFetch((url, body) => {
    if (url.includes(URLS.sql)) {
      if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
        return { code: 0, msg: '', data: [{ id: 'new1', hpath: '/T1' }] }
      }
      return { code: 0, msg: '', data: [] }
    }
    if (url.includes(URLS.importSY)) return { code: 0, msg: '', data: null }
    if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return { code: 0, msg: '', data: null }
    if (url.includes('/tmp/export')) return zipResponse()
    return { code: -1, msg: `unexpected fetch: ${url}`, data: null }
  })
}

/** 多篇 happy path 桩（源端标题按文档 ID 检索） */
function stubBatchHappyPath() {
  mockedKernelPost.mockImplementation(async (url: string, data: any) => {
    if (url === URLS.sql) {
      const stmt: string = data?.stmt || ''
      const content = stmt.includes("'d1'") ? 'T1' : 'T2'
      return { code: 0, msg: '', data: [{ content }] }
    }
    if (url === URLS.exportSYs) {
      return { code: 0, msg: '', data: { zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' } }
    }
    return { code: -1, msg: `unexpected kernel call: ${url}`, data: null }
  })
  return stubFetch((url, body) => {
    if (url.includes(URLS.sql)) {
      const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
      if (stmt.includes('hpath')) {
        return {
          code: 0,
          msg: '',
          data: stmt.includes("'T1'") ? [{ id: 'n1', hpath: '/T1' }] : [{ id: 'n2', hpath: '/T2' }],
        }
      }
      return { code: 0, msg: '', data: [] }
    }
    if (url.includes(URLS.importSY)) return { code: 0, msg: '', data: null }
    if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return { code: 0, msg: '', data: null }
    if (url.includes('/tmp/export')) return zipResponse()
    return { code: -1, msg: `unexpected fetch: ${url}`, data: null }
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
  mockedKernelPost.mockReset()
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

  it('transportCurrentDoc：命令上下文中的文档被传送', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()
    document.body.innerHTML = '<div data-id="123">进度提示</div>'

    const context = { protyle: { block: { rootID: 'doc1' } } }
    await plugin.transportCurrentDoc(context)

    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSY, { id: 'doc1' })
    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
    expect(successCall?.[0]).toContain('文档《T1》已成功传送至 测试实例')
    expect(successCall?.[0]).toContain('保存位置: 笔记一/T1')
    expect(successCall?.[1]).toBe(6000)
    // 进度提示节点已被清理
    expect(document.querySelector('[data-id="123"]')).toBeNull()
  })

  it('handleTransportDoc：进度提示 → 成功提示 → 清理进度节点', async () => {
    const plugin = await makePlugin(makeConfig())
    stubSingleDocHappyPath()
    document.body.innerHTML = '<div data-id="123">进度提示</div>'

    await plugin.handleTransportDoc('doc1')

    const progressCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('正在传送'))
    expect(progressCall?.[0]).toContain('[传送门] 正在传送《T1》至测试实例')
    expect(progressCall?.[0]).toContain('(笔记一)')
    expect(progressCall?.[1]).toBe(-1)

    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功传送'))
    expect(successCall?.[1]).toBe(6000)
    expect(document.querySelector('[data-id="123"]')).toBeNull()
  })

  it('handleTransportDoc：执行失败时错误提示且仍清理进度节点', async () => {
    const plugin = await makePlugin(makeConfig())
    mockedKernelPost.mockResolvedValue({ code: -1, msg: 'export boom', data: null })
    stubFetch(() => ({ code: 0, msg: '', data: [] }))
    document.body.innerHTML = '<div data-id="123">进度提示</div>'

    await plugin.handleTransportDoc('doc1')

    const errorCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('传送失败'))
    expect(errorCall?.[0]).toContain('✗ [传送门] 传送失败: 导出文档失败: export boom')
    expect(errorCall?.[2]).toBe('error')
    expect(document.querySelector('[data-id="123"]')).toBeNull()
  })

  it('handleTransportDocs：多篇批量成功提示包含篇数与位置', async () => {
    const plugin = await makePlugin(makeConfig())
    stubBatchHappyPath()
    document.body.innerHTML = '<div data-id="123">进度提示</div>'

    await plugin.handleTransportDocs(['d1', 'd2'])

    const progressCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('正在批量传送'))
    expect(progressCall?.[0]).toContain('[传送门] 正在批量传送 2 篇文档至测试实例')

    const successCall = mockedShow.mock.calls.find(([msg]) => String(msg).includes('已成功批量传送'))
    expect(successCall?.[0]).toContain('已成功批量传送 2 篇文档至 测试实例')
    expect(successCall?.[0]).toContain('保存位置: 笔记一/')
    expect(document.querySelector('[data-id="123"]')).toBeNull()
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
