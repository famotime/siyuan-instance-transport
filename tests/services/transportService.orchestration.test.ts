import type { TargetInstanceConfig } from '@/types/transport'

import { fetchSyncPost } from 'siyuan'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import * as transportServiceModule from '@/services/transportService'
import {
  resetImportAttempts,
  TransportService,
} from '@/services/transportService'

// `siyuan` 包在测试环境不可用（纯类型包），mock 内核侧 fetchSyncPost
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(),
}))

/** 捕获发往目标端的 SQL 语句，供转义断言使用 */
const capturedSqlStmts: string[] = []

const mockedKernelPost = vi.mocked(fetchSyncPost)

/** 内核 API 路径常量（与源码中的字符串保持一致） */
const URLS = {
  exportSY: '/api/export/exportSY',
  exportSYs: '/api/export/exportSYs',
  importSY: '/api/import/importSY',
  forwardProxy: '/api/network/forwardProxy',
  sql: '/api/query/sql',
  getIDs: '/api/filetree/getIDsByHPath',
  createDoc: '/api/filetree/createDocWithMd',
  moveDocs: '/api/filetree/moveDocsByID',
  getHPathByID: '/api/filetree/getHPathByID',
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

/** siyuan 内核 JSON 响应构造器 */
function kernelOk(data: any, code = 0, msg = '') {
  return {
    code,
    msg,
    data,
  }
}

type ApiHandler = (url: string, body: any, init?: any) => any

/** 模拟 fetch 超时中止：请求挂起直至 signal 触发 abort */
function hangUntilAborted(init?: any): Promise<never> {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const abortErr = new Error('The operation was aborted.')
      abortErr.name = 'AbortError'
      reject(abortErr)
    })
  })
}

/**
 * 将全局 fetch 替换为按 URL/请求体分发的桩。
 * handler 返回带 `ok` 字段的对象时原样透传（模拟原生 Response），
 * 否则包装为 `{ ok: true, status: 200, json }` 的成功响应。
 */
function stubFetch(handler: ApiHandler) {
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
    // handler 可能返回挂起的 Promise（模拟超时中止），必须 await 后再分发
    const result = await handler(url, body, init)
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

/** 原生 Response 形式的原始响应（含 ok/status/json） */
function rawJson(body: any, ok = true, status = 200, statusText = '') {
  return {
    ok,
    status,
    statusText,
    json: async () => body,
  }
}

function zipResponse() {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob(['fake-zip-bytes']),
  }
}

/** 拼装一条目标端 SQL 行 */
function docRow(id: string, hpath: string, content: string) {
  return {
    id,
    hpath,
    content,
  }
}

beforeEach(() => {
  mockedKernelPost.mockReset()
  capturedSqlStmts.length = 0
  // 导入尝试记录为模块级会话状态，每个用例前重置
  resetImportAttempts()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('transportService.postToTarget（传输层）', () => {
  it('直连 fetch：JSON 成功响应', async () => {
    const fetchMock = stubFetch(() => kernelOk({ notebooks: [] }))
    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/notebook/lsNotebooks', {})

    expect(res.ok).toBe(true)
    expect(res.status).toBe(200)
    expect(res.data).toEqual(kernelOk({ notebooks: [] }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:6806/api/notebook/lsNotebooks')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({})
  })

  it('非 JSON 响应体时 data 归一化为 null', async () => {
    // 模拟 json() 解析失败（对应真实 fetch 解析非 JSON body 的行为）
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token in JSON')
      },
    })))
    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {})

    expect(res.ok).toBe(true)
    expect(res.status).toBe(200)
    expect(res.data).toBeNull()
  })

  it('hTTP 非 2xx：ok=false 且透传状态码', async () => {
    stubFetch(() => rawJson(kernelOk(null, -1, 'err'), false, 500))
    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {})

    expect(res.ok).toBe(false)
    expect(res.status).toBe(500)
  })

  it('携带 Token 时写入 Authorization 头', async () => {
    const fetchMock = stubFetch(() => kernelOk(null))
    await TransportService.postToTarget('http://127.0.0.1:6806/', '/api/notebook/lsNotebooks', {}, { Authorization: 'Token tk' })

    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers.Authorization).toBe('Token tk')
    // cleanBaseUrl 去掉末尾斜杠
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:6806/api/notebook/lsNotebooks')
  })

  it('直连 fetch 抛错时自动降级思源内核代理', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk({
      status: 200,
      body: JSON.stringify(kernelOk('3.1.0')),
    }))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed: network blocked')
    }))

    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {})

    expect(res.ok).toBe(true)
    expect(res.status).toBe(200)
    expect(res.data).toEqual(kernelOk('3.1.0'))
    expect(mockedKernelPost).toHaveBeenCalledWith(
      URLS.forwardProxy,
      expect.objectContaining({
        url: 'http://127.0.0.1:6806/api/system/version',
        method: 'POST',
      }),
    )
  })

  it('内核代理返回对象 body 时不再二次 JSON.parse', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk({
      status: 200,
      body: kernelOk({ v: 1 }),
    }))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {})
    expect(res.data).toEqual(kernelOk({ v: 1 }))
  })

  it('内核代理失败（code!==0）时返回 ok=false', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk(null, -1, 'proxy error'))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    const res = await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {})
    expect(res).toEqual({
      ok: false,
      status: 0,
      data: null,
    })
  })

  it('传入外部 signal 时监听器用后移除，不随调用堆积', async () => {
    const fetchMock = stubFetch(() => kernelOk(null))
    const controller = new AbortController()
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')

    await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {}, {}, 5000, controller.signal)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    // 连续多次调用同一 signal 不会堆积监听器
    removeSpy.mockClear()
    await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {}, {}, 5000, controller.signal)
    await TransportService.postToTarget('http://127.0.0.1:6806', '/api/system/version', {}, {}, 5000, controller.signal)
    expect(removeSpy).toHaveBeenCalledTimes(2)
  })
})

describe('transportService.fetchTargetNotebooks', () => {
  it('成功拉取并过滤已关闭笔记本', async () => {
    stubFetch(() => kernelOk({
      notebooks: [
        {
          id: 'a',
          name: '打开的',
          icon: 'icon',
          closed: false,
        },
        {
          id: 'b',
          name: '关闭的',
          closed: true,
        },
      ],
    }))

    const list = await TransportService.fetchTargetNotebooks('http://127.0.0.1:6806')
    expect(list).toHaveLength(1)
    expect(list[0]).toEqual({
      id: 'a',
      name: '打开的',
      icon: 'icon',
      closed: false,
    })
  })

  it('空地址直接抛错', async () => {
    await expect(TransportService.fetchTargetNotebooks('')).rejects.toThrow('目标实例服务地址不能为空')
  })

  it('hTTP 401 且本机无 Token 重试可访问时，提示清空 Token', async () => {
    stubFetch((url, _body, init) => {
      if (init?.headers?.Authorization) {
        return rawJson(kernelOk(null, -1, 'auth failed'), false, 401)
      }
      return kernelOk({ notebooks: [] })
    })

    await expect(
      TransportService.fetchTargetNotebooks('http://127.0.0.1:6806', 'tk'),
    ).rejects.toThrow('请清空 API Token')
  })

  it('hTTP 401 重试仍失败时，抛标准鉴权失败错误', async () => {
    stubFetch(() => rawJson(kernelOk(null, -1, 'auth failed'), false, 401))

    await expect(
      TransportService.fetchTargetNotebooks('http://127.0.0.1:6806', 'tk'),
    ).rejects.toThrow('API Token 鉴权失败')
  })

  it('思源业务 code!==0 时透传其 msg', async () => {
    stubFetch(() => kernelOk(null, -1, 'notebook busy'))
    await expect(TransportService.fetchTargetNotebooks('http://127.0.0.1:6806')).rejects.toThrow('notebook busy')
  })

  it('内核代理连接失败（status 0）时给出连接性文案而非状态码异常', async () => {
    // 直连 fetch 失败 + 内核代理 code!==0 → postToTarget 返回 {ok:false, status:0}
    mockedKernelPost.mockResolvedValue(kernelOk(null, -1, 'connect target failed'))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed: network blocked')
    }))

    await expect(
      TransportService.fetchTargetNotebooks('http://127.0.0.1:6806'),
    ).rejects.toThrow('无法连接至目标实例 (http://127.0.0.1:6806)')
  })
})

describe('transportService.transportDoc（单篇编排）', () => {
  /** 单篇 happy path 的公共桩装配：根路径、无同名旧文档、导入产生 new1 */
  function stubHappyPath() {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    return stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        // 轮询查询携带 hpath 字段；存量同名查询仅查 id
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })
  }

  it('happy path：返回导入文档 hpath 并联动刷新/通知', async () => {
    const fetchMock = stubHappyPath()

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig())

    expect(hpath).toBe('/T1')
    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSY, { id: 'doc1' })
    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u))
    expect(calledUrls.some((u) => u.includes(URLS.importSY))).toBe(true)
    expect(calledUrls.some((u) => u.includes(URLS.reloadTree))).toBe(true)
    expect(calledUrls.some((u) => u.includes(URLS.pushMsg))).toBe(true)
  })

  it('autoReloadTree/remoteNotify 关闭时不发起联动请求', async () => {
    stubHappyPath()
    const fetchMock = vi.mocked(globalThis.fetch)
    await TransportService.transportDoc('doc1', 'T1', makeConfig({
      autoReloadTree: false,
      remoteNotify: false,
    }))

    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u))
    expect(calledUrls.some((u) => u.includes(URLS.reloadTree))).toBe(false)
    expect(calledUrls.some((u) => u.includes(URLS.pushMsg))).toBe(false)
  })

  it('未配置目标地址时抛引导错误且不发起任何请求', async () => {
    const fetchMock = stubFetch(() => kernelOk(null))
    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig({ targetUrl: '' })),
    ).rejects.toThrow('未配置目标实例地址')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('未配置目标笔记本时抛引导错误', async () => {
    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig({ targetNotebookId: '' })),
    ).rejects.toThrow('未配置目标笔记本')
  })

  it('导出失败（code!==0）时透传内核 msg', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk(null, -1, 'export boom'))
    stubFetch(() => kernelOk([]))

    await expect(TransportService.transportDoc('doc1', 'T1', makeConfig())).rejects.toThrow('导出文档失败: export boom')
  })

  it('导出包下载失败时抛 HTTP 状态错误', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' }))
    stubFetch(() => rawJson({}, false, 404, 'Not Found'))

    await expect(TransportService.transportDoc('doc1', 'T1', makeConfig())).rejects.toThrow(/下载导出包失败.*404/)
  })

  it('导入上传 HTTP 失败时抛上传错误', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' }))
    stubFetch((url) => {
      if (url.includes('/tmp/export')) return zipResponse()
      if (url.includes(URLS.importSY)) return rawJson({}, false, 500)
      if (url.includes(URLS.sql)) return kernelOk([])
      return kernelOk(null)
    })

    await expect(TransportService.transportDoc('doc1', 'T1', makeConfig())).rejects.toThrow('上传目标库失败: HTTP 500')
  })

  it('导入业务失败（code!==0）时透传目标端 msg', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' }))
    stubFetch((url) => {
      if (url.includes('/tmp/export')) return zipResponse()
      if (url.includes(URLS.importSY)) return kernelOk(null, -1, 'bad import')
      if (url.includes(URLS.sql)) return kernelOk([])
      return kernelOk(null)
    })

    await expect(TransportService.transportDoc('doc1', 'T1', makeConfig())).rejects.toThrow('目标库导入失败: bad import')
  })

  it('直连上传遇网络层失败（CORS/私网限制）时降级内核代理转发', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      if (url === URLS.forwardProxy) {
        return kernelOk({
          status: 200,
          body: JSON.stringify(kernelOk(null)),
        })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('ORDER BY updated')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) {
        throw new TypeError('Failed to fetch: blocked by CORS')
      }
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig())

    expect(hpath).toBe('/T1')
    expect(mockedKernelPost).toHaveBeenCalledWith(
      URLS.forwardProxy,
      expect.objectContaining({
        url: 'http://127.0.0.1:6806/api/import/importSY',
        payloadEncoding: 'base64',
      }),
    )
  })

  it('直连上传超时中止时抛超时错误且不降级代理（避免结果未知时重复导入）', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    stubFetch((url, body, init) => {
      if (url.includes(URLS.importSY)) return hangUntilAborted(init)
      if (url.includes(URLS.sql)) return kernelOk([])
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig(), { uploadTimeoutMs: 50 }),
    ).rejects.toThrow('上传目标库超时')
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.forwardProxy, expect.anything())
  })

  it('导出包下载超时时中止并抛超时错误', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    stubFetch((url, body, init) => {
      if (url.includes('/tmp/export')) return hangUntilAborted(init)
      if (url.includes(URLS.sql)) return kernelOk([])
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig(), { downloadTimeoutMs: 50 }),
    ).rejects.toThrow('下载导出包失败超时')
  })

  it('非根目标路径：自动创建层级文档并将导入文档移动到该节点下', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) {
        // /A 已存在，/A/B 不存在
        return body?.path === '/A' ? kernelOk(['idA']) : kernelOk([])
      }
      if (url.includes(URLS.createDoc)) return kernelOk('idB')
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.getHPathByID)) return kernelOk('/A/B/T1')
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A/B' }))

    expect(hpath).toBe('/A/B/T1')
    const createCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.createDoc))
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0][1].body && JSON.parse(createCalls[0][1].body)).toEqual({
      notebook: 'nb1',
      path: '/A/B',
      markdown: '',
    })
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(moveCalls).toHaveLength(1)
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['new1'],
      toID: 'idB',
    })
  })

  it('目标路径已存在时不再重复创建，且移动到已有节点', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.getHPathByID)) return kernelOk('/A/T1')
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A' }))

    expect(hpath).toBe('/A/T1')
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.createDoc))).toHaveLength(0)
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['new1'],
      toID: 'idA',
    })
  })
})

describe('transportService.transportDocs（批量编排）', () => {
  it('空数组直接返回根路径，不发起导出', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk(null))
    const result = await TransportService.transportDocs([], makeConfig())
    expect(result).toBe('/')
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.exportSYs, expect.anything())
  })

  it('单篇入参走单篇复用分支（exportSY 而非 exportSYs）', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.sql) {
        return kernelOk([{ content: 'T1' }])
      }
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('hpath')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const result = await TransportService.transportDocs(['doc1'], makeConfig())

    expect(result).toBe('/T1')
    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSY, { id: 'doc1' })
    expect(mockedKernelPost).not.toHaveBeenCalledWith(URLS.exportSYs, expect.anything())
  })

  it('多篇根路径：批量导出上传，不执行移动', async () => {
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === URLS.sql) {
        // 源端标题查询按文档 ID 检索
        return kernelOk([{ content: data?.stmt?.includes("'d1'") ? 'T1' : 'T2' }])
      }
      if (url === URLS.exportSYs) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('hpath')) {
          return kernelOk(stmt.includes("'T1'")
            ? [docRow('n1', '/T1', 'T1')]
            : [docRow('n2', '/T2', 'T2')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const result = await TransportService.transportDocs(['d1', 'd2'], makeConfig())

    expect(result).toBe('/')
    expect(mockedKernelPost).toHaveBeenCalledWith(URLS.exportSYs, { ids: ['d1', 'd2'] })
    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u))
    expect(calledUrls.filter((u) => u.includes(URLS.importSY))).toHaveLength(1)
    expect(calledUrls.some((u) => u.includes(URLS.moveDocs))).toBe(false)
    expect(calledUrls.some((u) => u.includes(URLS.reloadTree))).toBe(true)
  })

  it('多篇非根路径：解析各标题新节点并批量移动', async () => {
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === URLS.sql) {
        return kernelOk([{ content: data?.stmt?.includes("'d1'") ? 'T1' : 'T2' }])
      }
      if (url === URLS.exportSYs) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('hpath')) {
          return kernelOk(stmt.includes("'T1'")
            ? [docRow('n1', '/T1', 'T1')]
            : [docRow('n2', '/T2', 'T2')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const result = await TransportService.transportDocs(['d1', 'd2'], makeConfig({ targetPath: '/A' }))

    expect(result).toBe('/A')
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(moveCalls).toHaveLength(1)
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['n1', 'n2'],
      toID: 'idA',
    })
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.createDoc))).toHaveLength(0)
  })

  it('批量时单个标题解析失败不阻断其余文档移动', async () => {
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === URLS.sql) {
        return kernelOk([{ content: data?.stmt?.includes("'d1'") ? 'T1' : 'T2' }])
      }
      if (url === URLS.exportSYs) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('hpath')) {
          // T1 的轮询查询始终返回空（模拟解析失败超时由调用方捕获），T2 正常
          if (stmt.includes("'T1'")) return kernelOk([])
          return kernelOk([docRow('n2', '/T2', 'T2')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const result = await TransportService.transportDocs(['d1', 'd2'], makeConfig({ targetPath: '/A' }))

    expect(result).toBe('/A')
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['n2'],
      toID: 'idA',
    })
  })
})

describe('transportService SQL 参数转义', () => {
  it('文档标题含单引号时，快照与轮询语句均做转义', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const quotedTitle = "O'Brien"
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        capturedSqlStmts.push(stmt)
        if (stmt.includes('ORDER BY updated')) {
          return kernelOk([docRow('new1', `/${quotedTitle}`, quotedTitle)])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc('doc1', quotedTitle, makeConfig())

    expect(hpath).toBe(`/${quotedTitle}`)
    // 存量同名快照与轮询语句都使用转义后的字面量，而不是原始单引号
    const escapedCount = capturedSqlStmts.filter((stmt) => stmt.includes("O''Brien")).length
    expect(escapedCount).toBeGreaterThanOrEqual(2)
    expect(capturedSqlStmts.some((stmt) => stmt.includes("content='O'Brien'"))).toBe(false)
  })

  it('目标路径与笔记本含单引号时，兜底 SQL 语句做转义', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const quotedPath = "/it's"
    let getIDsCalls = 0
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) {
        // 逐级检查阶段判定为已存在；循环结束后的兜底 getIDs 返回空，走 SQL 兜底分支
        getIDsCalls += 1
        return getIDsCalls === 1 ? kernelOk(["idA'x"]) : kernelOk([])
      }
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        capturedSqlStmts.push(stmt)
        if (stmt.includes('ORDER BY updated')) {
          // 导入后的新文档轮询查询
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        if (stmt.includes('hpath=') && stmt.includes('LIMIT 1')) {
          // 目标路径 SQL 兜底查询
          return kernelOk([{
            id: "idSql'x",
            hpath: quotedPath,
          }])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.getHPathByID)) return kernelOk(`${quotedPath}/T1`)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc(
      'doc1',
      'T1',
      makeConfig({
        targetPath: quotedPath,
        targetNotebookId: "nb'1",
      }),
    )

    expect(hpath).toBe(`${quotedPath}/T1`)
    const stmt = capturedSqlStmts.find((s) => s.includes('hpath=') && s.includes("box='nb''1'"))
    expect(stmt, '兜底 SQL 应包含转义后的 notebookId 与 hpath').toBeTruthy()
    expect(stmt).toContain("hpath='/it''s'")
    // 移动使用 SQL 兜底返回的目标节点 ID
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['new1'],
      toID: "idSql'x",
    })
  })
})

describe('transportService 传送编排幂等恢复（阶段状态机）', () => {
  /** 可切换的 SQL 轮询结果：模拟目标端索引延迟出现 */
  function stubWithPollRow(getPollRow: () => any | null) {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    return stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          const row = getPollRow()
          return row ? kernelOk([row]) : kernelOk([])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })
  }

  it('上传后定位超时：重试复用已导入文档，不重复导出上传', async () => {
    let pollRow: any = null
    const fetchMock = stubWithPollRow(() => pollRow)

    // 第一次：目标端索引迟迟未出现，轮询超时抛错（已导入，但编排未完成）
    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig(), {
        pollTimeoutMs: 30,
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow('建立索引超时')

    // 第二次（自动重探测后的重试）：索引就绪，应直接定位既有导入并完成移动
    pollRow = docRow('new1', '/T1', 'T1')
    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig(), {
      pollTimeoutMs: 100,
      pollIntervalMs: 10,
    })

    expect(hpath).toBe('/T1')
    // 关键断言：重试没有重新导出/上传，目标端不会产生第二篇同名文档
    const exportCalls = mockedKernelPost.mock.calls.filter(([u]) => u === URLS.exportSY)
    expect(exportCalls).toHaveLength(1)
    const importCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.importSY))
    expect(importCalls).toHaveLength(1)
  })

  it('上传结果未知（超时中止）后重试：甄别已导入则跳过上传直接定位', async () => {
    let pollRow: any = null
    const importSYShouldHang = true
    const fetchMock = stubFetch((url, body, init) => {
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          return pollRow ? kernelOk([pollRow]) : kernelOk([])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) {
        // 首次上传挂起直至超时中止（结果未知：请求可能已到达并完成导入）
        return importSYShouldHang ? hangUntilAborted(init) : kernelOk(null)
      }
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })

    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig(), { uploadTimeoutMs: 40 }),
    ).rejects.toThrow('上传目标库超时')

    // 重试：短轮询甄别命中（索引此时就绪）→ 跳过导出上传，直接定位返回
    pollRow = docRow('new1', '/T1', 'T1')
    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig(), {
      recoverTimeoutMs: 100,
      pollIntervalMs: 10,
    })

    expect(hpath).toBe('/T1')
    const importCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.importSY))
    expect(importCalls).toHaveLength(1)
  })

  it('上传明确被目标端拒绝（HTTP 错误）后重试：全新导出上传不残留旧记录', async () => {
    let importStatus = 500
    stubFetch((url, body) => {
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return rawJson(kernelOk(null), importStatus < 400, importStatus)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null)
    })
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })

    await expect(TransportService.transportDoc('doc1', 'T1', makeConfig())).rejects.toThrow('上传目标库失败: HTTP 500')

    // 重试：明确拒绝意味着目标端未导入，重新导出上传（第二次恢复 200）
    importStatus = 200
    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig())
    expect(hpath).toBe('/T1')
    const exportCalls = mockedKernelPost.mock.calls.filter(([u]) => u === URLS.exportSY)
    expect(exportCalls).toHaveLength(2)
  })

  it('批量全部定位失败时抛错，重试复用已导入文档完成移动', async () => {
    let batchPollRows: boolean = false
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === URLS.sql) {
        return kernelOk([{ content: data?.stmt?.includes("'d1'") ? 'T1' : 'T2' }])
      }
      if (url === URLS.exportSYs) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          return batchPollRows
            ? kernelOk(stmt.includes("'T1'") ? [docRow('n1', '/T1', 'T1')] : [docRow('n2', '/T2', 'T2')])
            : kernelOk([])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    // 第一次：所有标题的索引均未出现 → 全部定位失败，按失败抛出
    await expect(
      TransportService.transportDocs(['d1', 'd2'], makeConfig({ targetPath: '/A' }), {
        pollTimeoutMs: 30,
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow('全部定位失败')

    // 第二次：索引就绪 → 不再重新导出上传，直接定位并批量移动
    batchPollRows = true
    const result = await TransportService.transportDocs(['d1', 'd2'], makeConfig({ targetPath: '/A' }), {
      pollTimeoutMs: 100,
      pollIntervalMs: 10,
    })
    expect(result).toBe('/A')
    const exportCalls = mockedKernelPost.mock.calls.filter(([u]) => u === URLS.exportSYs)
    expect(exportCalls).toHaveLength(1)
    const importCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.importSY))
    expect(importCalls).toHaveLength(1)
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['n1', 'n2'],
      toID: 'idA',
    })
  })

  it('批量部分标题定位失败时通过进度回调如实报告', async () => {
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === URLS.sql) {
        return kernelOk([{ content: data?.stmt?.includes("'d1'") ? 'T1' : 'T2' }])
      }
      if (url === URLS.exportSYs) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-batch.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          // T1 的索引始终未出现（部分定位失败），T2 正常
          return stmt.includes("'T1'") ? kernelOk([]) : kernelOk([docRow('n2', '/T2', 'T2')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })
    const progressTexts: string[] = []
    const onProgress = (text: string) => progressTexts.push(text)

    const result = await TransportService.transportDocs(
      ['d1', 'd2'],
      makeConfig({ targetPath: '/A' }),
      {
        pollTimeoutMs: 30,
        pollIntervalMs: 10,
        onProgress,
      },
    )

    expect(result).toBe('/A')
    const warning = progressTexts.find((t) => t.includes('部分文档未能移动至目标路径'))
    expect(warning).toContain('《T1》')
  })
})

describe('transportService 移动结果轮询验证（SM-17）', () => {
  function stubMovePollScenario() {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    return stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) return kernelOk(['idA'])
      if (url.includes(URLS.sql)) {
        const stmt = typeof body?.stmt === 'string' ? body.stmt : ''
        if (stmt.includes('ORDER BY updated')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.getHPathByID)) return kernelOk('/A/T1')
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })
  }

  it('移动后 hpath 未立即反映目标路径时轮询直至更新', async () => {
    stubMovePollScenario()
    // 前两次 getHPathByID 仍返回旧位置（索引未更新），随后反映移动结果
    let getHPathCalls = 0
    const fetchMock = vi.mocked(globalThis.fetch)
    const prevImpl = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: any, init?: any) => {
      const url = String(input)
      if (url.includes(URLS.getHPathByID)) {
        getHPathCalls += 1
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
        const path = getHPathCalls <= 2 ? '/T1' : '/A/T1'
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            msg: '',
            data: path,
            body,
          }),
        }
      }
      return prevImpl(input, init)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A' }), {
      movePollTimeoutMs: 300,
      pollIntervalMs: 10,
    })

    expect(hpath).toBe('/A/T1')
    expect(getHPathCalls).toBeGreaterThanOrEqual(3)
  })

  it('轮询超时仍未更新时退回伪造路径兜底', async () => {
    stubMovePollScenario()
    const fetchMock = vi.mocked(globalThis.fetch)
    const prevImpl = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: any, init?: any) => {
      const url = String(input)
      if (url.includes(URLS.getHPathByID)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            msg: '',
            data: '/stale-position',
          }),
        }
      }
      return prevImpl(input, init)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A' }), {
      movePollTimeoutMs: 80,
      pollIntervalMs: 10,
    })

    // 超时兜底：目标路径 + 文档标题
    expect(hpath).toBe('/A/T1')
    // 确实执行了多轮轮询而非单次读取
    const pollCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.getHPathByID))
    expect(pollCalls.length).toBeGreaterThan(2)
  })
})

describe('transportService 目标路径创建竞态（TOCTOU 兜底）', () => {
  it('createDocWithMd 报已存在时重查命中视为并发方已创建，编排继续', async () => {
    mockedKernelPost.mockImplementation(async (url: string) => {
      if (url === URLS.exportSY) {
        return kernelOk({ zip: 'http://127.0.0.1:6806/tmp/export-doc1.zip' })
      }
      return kernelOk(null, -1, `unexpected kernel call: ${url}`)
    })
    let pathBCheckCalls = 0
    const fetchMock = stubFetch((url, body) => {
      if (url.includes(URLS.getIDs)) {
        // /A 已存在；/A/B 首次检查不存在，创建竞态重查与最终查询均命中
        if (body?.path === '/A') return kernelOk(['idA'])
        pathBCheckCalls += 1
        return pathBCheckCalls === 1 ? kernelOk([]) : kernelOk(['idB'])
      }
      if (url.includes(URLS.createDoc)) {
        // 模拟另一并发传送先一步创建了 /A/B：内核对已存在路径报错
        return kernelOk(null, -1, 'document already exists')
      }
      if (url.includes(URLS.sql)) {
        if (typeof body?.stmt === 'string' && body.stmt.includes('ORDER BY updated')) {
          return kernelOk([docRow('new1', '/T1', 'T1')])
        }
        return kernelOk([])
      }
      if (url.includes(URLS.importSY)) return kernelOk(null)
      if (url.includes(URLS.moveDocs)) return kernelOk(null)
      if (url.includes(URLS.getHPathByID)) return kernelOk('/A/B/T1')
      if (url.includes(URLS.reloadTree) || url.includes(URLS.pushMsg)) return kernelOk(null)
      if (url.includes('/tmp/export')) return zipResponse()
      return kernelOk(null, -1, `unexpected fetch: ${url}`)
    })

    const hpath = await TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A/B' }))

    expect(hpath).toBe('/A/B/T1')
    // 创建失败被竞态重查兜底，仅发起一次创建请求且未抛错
    const createCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.createDoc))
    expect(createCalls).toHaveLength(1)
    const moveCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes(URLS.moveDocs))
    expect(JSON.parse(moveCalls[0][1].body)).toEqual({
      fromIDs: ['new1'],
      toID: 'idB',
    })
  })

  it('createDocWithMd 失败且重查仍未命中时按失败抛出', async () => {
    mockedKernelPost.mockImplementation(async () => kernelOk(null, -1, 'kernel error'))
    stubFetch((url, _body) => {
      if (url.includes(URLS.getIDs)) return kernelOk([])
      if (url.includes(URLS.createDoc)) return kernelOk(null, -1, 'disk full')
      if (url.includes(URLS.sql)) return kernelOk([])
      return kernelOk(null)
    })

    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/A' })),
    ).rejects.toThrow('在目标实例创建层次化文档 [/A] 失败: disk full')
  })

  it('createDocWithMd 返回 status 0（无法连接目标实例）时抛出连接性错误而非 HTTP 0', async () => {
    mockedKernelPost.mockResolvedValue(kernelOk(null, -1, 'connect refused'))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))

    await expect(
      TransportService.transportDoc('doc1', 'T1', makeConfig({ targetPath: '/传送目录' })),
    ).rejects.toThrow('无法连接至目标实例 (http://127.0.0.1:6806)')
  })
})

describe('transportService 公开导出与兼容门面（RF-008）', () => {
  it('保持所有命名导出与 TransportService 静态门面方法完整', () => {
    const expectedModuleExports = [
      'resetImportAttempts',
      'cleanBaseUrl',
      'createHeaders',
      'isMixedContent',
      'isStaleTokenError',
      'STALE_TOKEN_HINT',
      'postToTarget',
      'getFileFromTarget',
      'putFileToTarget',
      'fetchTargetNotebooks',
      'normalizePath',
      'ensureTargetPathExists',
      'moveDocsByID',
      'transportDoc',
      'transportDocs',
      'checkIsSiyuanInstance',
      'getLocalSiyuanPortsFromSystem',
      'isCurrentInstance',
      'autoDiscoverInstances',
    ] as const
    for (const name of expectedModuleExports) {
      expect(transportServiceModule[name]).toBeDefined()
    }

    const expectedStaticMethods = [
      'escapeSqlLiteral',
      'resetImportAttempts',
      'cleanBaseUrl',
      'isMixedContent',
      'postToTarget',
      'fetchTargetNotebooks',
      'normalizePath',
      'ensureTargetPathExists',
      'moveDocsByID',
      'transportDoc',
      'transportDocs',
      'checkIsSiyuanInstance',
      'getLocalSiyuanPortsFromSystem',
      'isCurrentInstance',
      'autoDiscoverInstances',
    ] as const
    for (const name of expectedStaticMethods) {
      expect(typeof TransportService[name]).toBe('function')
    }
  })
})
