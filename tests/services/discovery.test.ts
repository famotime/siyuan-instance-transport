import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  autoDiscoverInstances,
  checkIsSiyuanInstance,
  getLocalSiyuanPortsFromSystem,
  isCurrentInstance,
} from '@/services/discovery'

// `siyuan` 包在测试环境不可用（纯类型包），mock 内核侧 fetchSyncPost：
// 默认返回失败，使 postToTarget 的内核代理兜底对"死亡端点"快速失败
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(async () => ({
    code: -1,
    msg: 'proxy unavailable',
    data: null,
  })),
}))

interface LiveEndpoint {
  host: string
  port: number | string
  /** /api/system/version 返回的版本号，默认 3.1.0 */
  version?: string
  /** lsNotebooks 返回 401（强制鉴权） */
  auth?: boolean
  /** lsNotebooks 返回业务错误且 msg 含 auth（另一种 needToken 判定分支） */
  authMsg?: boolean
  /** 仅该协议可连通（未指定时 http/https 均可） */
  protocol?: 'http' | 'https'
}

/**
 * 将全局 fetch 替换为探测场景桩：
 * - 命中 live 端点的 version/lsNotebooks 按配置响应；
 * - 其余请求记录 URL 后以 TypeError 快速失败（模拟连接拒绝）；
 * - 已中止的 signal 立即抛 AbortError。
 */
function stubDiscoveryFetch(live: LiveEndpoint[], requestedUrls: string[]) {
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = String(input)
    requestedUrls.push(url)
    if (init?.signal?.aborted) {
      const abortErr = new Error('The operation was aborted.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    const match = url.match(/^(https?):\/\/([^:/]+):(\d+)(\/api\/.*)$/)
    if (!match) throw new TypeError('fetch failed')
    const [, protocol, host, port] = match
    const entry = live.find((e) => e.host === host && String(e.port) === port)
    if (!entry) throw new TypeError('fetch failed')
    if (entry.protocol && entry.protocol !== protocol) throw new TypeError('fetch failed')
    if (url.includes('/api/system/version')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          msg: '',
          data: entry.version ?? '3.1.0',
        }),
      }
    }
    if (url.includes('/api/notebook/lsNotebooks')) {
      if (entry.auth) {
        return {
          ok: false,
          status: 401,
          json: async () => ({
            code: -1,
            msg: 'auth failed',
            data: null,
          }),
        }
      }
      if (entry.authMsg) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: -1,
            msg: 'Auth error: token mismatch',
            data: null,
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          msg: '',
          data: { notebooks: [] },
        }),
      }
    }
    throw new TypeError('fetch failed')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/**
 * 安装 window.require 桩（模拟 Electron 环境），提供读取 port.json 的
 * fs/path/os 假模块；pid 存活检查走真实 process.kill(pid, 0)
 */
function installRequireStub(portJson: Record<string, number>, opts?: { exists?: boolean, throwOnRead?: boolean }) {
  ;(window as any).require = (name: string) => {
    if (name === 'fs') {
      return {
        existsSync: (p: string) => (opts?.exists === false ? false : p.replaceAll('\\', '/').endsWith('.config/siyuan/port.json')),
        readFileSync: () => {
          if (opts?.throwOnRead) throw new Error('read error')
          return JSON.stringify(portJson)
        },
      }
    }
    if (name === 'path') return { join: (...parts: string[]) => parts.join('/') }
    if (name === 'os') return { homedir: () => '/fake-home' }
    return null
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  window.happyDOM?.setURL('http://127.0.0.1:6806')
  // 屏蔽真实 Electron require：getLocalSiyuanPortsFromSystem 不读取本机真实 port.json
  ;(window as any).require = () => null
})

afterEach(() => {
  delete (window as any).require
  vi.unstubAllGlobals()
})

describe('checkIsSiyuanInstance（单实例探测与鉴权甄别）', () => {
  it('正常实例：返回版本号、isLocal，鉴权探测通过时无需 Token', async () => {
    stubDiscoveryFetch([{
      host: '127.0.0.1',
      port: 6807,
    }], [])

    const result = await checkIsSiyuanInstance('http://127.0.0.1:6807/')

    expect(result).toEqual({
      url: 'http://127.0.0.1:6807',
      version: '3.1.0',
      needToken: false,
      isLocal: true,
    })
  })

  it('二段探测 401 时标注 needToken', async () => {
    stubDiscoveryFetch([{
      host: '127.0.0.1',
      port: 6807,
      auth: true,
    }], [])

    const result = await checkIsSiyuanInstance('http://127.0.0.1:6807')

    expect(result?.needToken).toBe(true)
    expect(result?.version).toBe('3.1.0')
  })

  it('鉴权探测返回含 auth 的业务错误时标注 needToken', async () => {
    stubDiscoveryFetch([{
      host: '127.0.0.1',
      port: 6807,
      authMsg: true,
    }], [])

    const result = await checkIsSiyuanInstance('http://127.0.0.1:6807')

    expect(result?.needToken).toBe(true)
  })

  it('局域网地址 isLocal 为 false', async () => {
    stubDiscoveryFetch([{
      host: '192.168.1.5',
      port: 6806,
    }], [])

    const result = await checkIsSiyuanInstance('http://192.168.1.5:6806')

    expect(result?.isLocal).toBe(false)
    expect(result?.url).toBe('http://192.168.1.5:6806')
  })

  it('域名中包含 127.0.0.1 子串时不得误判为本机，0.0.0.0 识别为本机', async () => {
    stubDiscoveryFetch([
      {
        host: '127.0.0.1.example.com',
        port: 6806,
      },
      {
        host: '0.0.0.0',
        port: 6807,
      },
    ], [])

    const fakeLocal = await checkIsSiyuanInstance('http://127.0.0.1.example.com:6806')
    expect(fakeLocal?.isLocal).toBe(false)

    const anyLocal = await checkIsSiyuanInstance('http://0.0.0.0:6807')
    expect(anyLocal?.isLocal).toBe(true)
  })

  it('响应为非 JSON 内容（非思源服务）返回 null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON')
      },
    })))

    expect(await checkIsSiyuanInstance('http://127.0.0.1:9999')).toBeNull()
  })

  it('响应为普通对象但无 code/msg 结构（非思源服务）返回 null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ hello: 'world' }),
    })))

    expect(await checkIsSiyuanInstance('http://127.0.0.1:9999')).toBeNull()
  })

  it('思源标准 JSON 但 code!==0（鉴权保护）按 needToken 实例返回', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: -1,
        msg: 'auth failed',
        data: null,
      }),
    })))

    const result = await checkIsSiyuanInstance('http://127.0.0.1:6807')
    expect(result).toEqual({
      url: 'http://127.0.0.1:6807',
      needToken: true,
      isLocal: true,
    })
  })

  it('空地址直接返回 null 且不发起请求', async () => {
    const fetchMock = stubDiscoveryFetch([], [])
    expect(await checkIsSiyuanInstance('')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('连接失败（fetch 与内核代理均失败）返回 null', async () => {
    stubDiscoveryFetch([], [])
    expect(await checkIsSiyuanInstance('http://127.0.0.1:6807')).toBeNull()
  })
})

describe('isCurrentInstance（自身判定与端口归一化）', () => {
  it('localhost 与 127.0.0.1 同端口视为自身', () => {
    window.happyDOM?.setURL('http://127.0.0.1:6806')
    expect(isCurrentInstance('http://localhost:6806')).toBe(true)
    expect(isCurrentInstance('http://127.0.0.1:6806')).toBe(true)
    expect(isCurrentInstance('http://0.0.0.0:6806')).toBe(true)
  })

  it('同主机不同端口非自身', () => {
    window.happyDOM?.setURL('http://127.0.0.1:6806')
    expect(isCurrentInstance('http://127.0.0.1:6807')).toBe(false)
  })

  it('局域网地址非自身', () => {
    window.happyDOM?.setURL('http://127.0.0.1:6806')
    expect(isCurrentInstance('http://192.168.1.5:6806')).toBe(false)
  })

  it('无显式端口时按协议默认端口归一化', () => {
    window.happyDOM?.setURL('http://localhost')
    expect(isCurrentInstance('http://localhost:80')).toBe(true)
    window.happyDOM?.setURL('https://example.com')
    expect(isCurrentInstance('https://example.com:443')).toBe(true)
    expect(isCurrentInstance('https://example.com')).toBe(true)
  })

  it('外部域名主机不一致时非自身', () => {
    window.happyDOM?.setURL('https://example.com')
    expect(isCurrentInstance('https://other.example.com')).toBe(false)
  })

  it('非法 URL 返回 false', () => {
    expect(isCurrentInstance('not a url')).toBe(false)
    expect(isCurrentInstance('')).toBe(false)
  })
})

describe('getLocalSiyuanPortsFromSystem（系统 port.json 读取）', () => {
  it('存活进程的端口保留，退出进程端口被剔除', async () => {
    installRequireStub({
      999999901: 6806, // 不存在的 pid → kill 检查失败 → 剔除
      [String(process.pid)]: 6808, // 当前测试进程 → 存活
    })

    expect(getLocalSiyuanPortsFromSystem()).toEqual([6808])
  })

  it('全部进程已退出时回退返回文件中的全部有效端口', () => {
    installRequireStub({
      999999901: 6806,
      999999902: 7000,
    })

    const ports = getLocalSiyuanPortsFromSystem()
    expect(ports.sort((a, b) => a - b)).toEqual([6806, 7000])
  })

  it('无效端口（0/超范围）被过滤', () => {
    installRequireStub({
      999999901: 0,
      999999902: 70000,
      999999903: 6806,
    })

    expect(getLocalSiyuanPortsFromSystem()).toEqual([6806])
  })

  it('同端口多条记录去重', () => {
    installRequireStub({
      [String(process.pid)]: 6806,
      999999901: 6806,
    })

    expect(getLocalSiyuanPortsFromSystem()).toEqual([6806])
  })

  it('port.json 不存在返回空数组', () => {
    installRequireStub({}, { exists: false })
    expect(getLocalSiyuanPortsFromSystem()).toEqual([])
  })

  it('port.json 内容非法时返回空数组', () => {
    installRequireStub({}, { throwOnRead: true })
    expect(getLocalSiyuanPortsFromSystem()).toEqual([])
  })

  it('require 模块不可用（纯浏览器环境）返回空数组', () => {
    // beforeEach 已安装 () => null 桩：fs/path/os 均不可得
    expect(getLocalSiyuanPortsFromSystem()).toEqual([])
  })
})

describe('autoDiscoverInstances（梯级扫描编排）', () => {
  it('本机实例发现：preferred 端口参与探测、排除自身、onFound 实时回调', async () => {
    const requestedUrls: string[] = []
    stubDiscoveryFetch(
      [
        {
          host: '127.0.0.1',
          port: 6807,
          version: '3.1.0',
        },
        {
          host: '127.0.0.1',
          port: 6808,
          version: '3.0.0',
          auth: true,
        },
      ],
      requestedUrls,
    )
    const foundUrls: string[] = []

    const list = await autoDiscoverInstances(
      undefined,
      (item) => foundUrls.push(item.url),
      'http://127.0.0.1:6809',
    )

    const ports = list.map((item) => Number(new URL(item.url).port)).sort((a, b) => a - b)
    expect(ports).toEqual([6807, 6808])
    // 自身（当前页面端口 6806）严格排除
    expect(list.some((item) => Number(new URL(item.url).port) === 6806)).toBe(false)
    // needToken / 版本 / isLocal 标注正确
    const by6807 = list.find((item) => item.url.includes(':6807'))
    const by6808 = list.find((item) => item.url.includes(':6808'))
    expect(by6807).toMatchObject({
      needToken: false,
      version: '3.1.0',
      isLocal: true,
    })
    expect(by6808).toMatchObject({
      needToken: true,
      version: '3.0.0',
      isLocal: true,
    })
    // onFound 与最终列表一致
    expect(foundUrls.sort()).toEqual(list.map((item) => item.url).sort())
    // preferred 端口被优先探测
    expect(requestedUrls).toContain('http://127.0.0.1:6809/api/system/version')
  })

  it('hTTP 页面优先探测 http 且命中后不再探测 https 备选；https-only 端口走降级', async () => {
    const requestedUrls: string[] = []
    stubDiscoveryFetch(
      [
        {
          host: '127.0.0.1',
          port: 6808,
          protocol: 'http',
        },
        {
          host: '127.0.0.1',
          port: 6518,
          protocol: 'https',
        },
      ],
      requestedUrls,
    )

    const list = await autoDiscoverInstances()
    const ports = list.map((item) => Number(new URL(item.url).port)).sort((a, b) => a - b)
    expect(ports).toEqual([6518, 6808])

    // 6808：http 首选命中，https 备选未发起
    expect(requestedUrls).toContain('http://127.0.0.1:6808/api/system/version')
    expect(requestedUrls.some((u) => u.startsWith('https://127.0.0.1:6808'))).toBe(false)
    // 6518：http 失败后按序降级 https
    const httpIdx = requestedUrls.findIndex((u) => u.startsWith('http://127.0.0.1:6518'))
    const httpsIdx = requestedUrls.findIndex((u) => u.startsWith('https://127.0.0.1:6518'))
    expect(httpIdx).toBeGreaterThanOrEqual(0)
    expect(httpsIdx).toBeGreaterThan(httpIdx)
  })

  it('localhost 环境兜底扫描常见网段并发现局域网实例', async () => {
    const requestedUrls: string[] = []
    stubDiscoveryFetch([{
      host: '192.168.1.5',
      port: 6806,
      version: '3.1.2',
    }], requestedUrls)

    const list = await autoDiscoverInstances()

    const lan = list.find((item) => item.url.includes('192.168.1.5'))
    expect(lan).toMatchObject({
      isLocal: false,
      version: '3.1.2',
      needToken: false,
    })
    expect(requestedUrls).toContain('http://192.168.1.5:6806/api/system/version')
  })

  it('发现局域网实例后中止：不再扫描后续批次与网段', async () => {
    const requestedUrls: string[] = []
    stubDiscoveryFetch([{
      host: '192.168.1.5',
      port: 6806,
    }], requestedUrls)
    const controller = new AbortController()

    const list = await autoDiscoverInstances(controller.signal, (item) => {
      if (item.url.includes('192.168.1.5')) {
        controller.abort()
      }
    })

    expect(list.some((item) => item.url.includes('192.168.1.5'))).toBe(true)
    // 中止后不再发起第二个子网（192.168.0.x）的任何请求
    expect(requestedUrls.some((u) => u.includes('192.168.0.'))).toBe(false)
    // 中止点之后（第二批 192.168.1.22+）不再发起请求
    expect(requestedUrls.some((u) => u.includes('192.168.1.22'))).toBe(false)
  })

  it('外部域名访问时不盲扫私网网段且优先探测 https', async () => {
    window.happyDOM?.setURL('https://example.com')
    const requestedUrls: string[] = []
    stubDiscoveryFetch([], requestedUrls)

    const list = await autoDiscoverInstances()

    expect(list).toEqual([])
    expect(requestedUrls.length).toBeGreaterThan(0)
    // 全部为本机探测请求且主选协议为 https（HTTPS 页面优先）
    expect(requestedUrls.every((u) => u.startsWith('https://127.0.0.1:'))).toBe(true)
    // 不发起任何 192.168 网段扫描
    expect(requestedUrls.some((u) => u.includes('192.168.'))).toBe(false)
  })

  it('signal 预先中止时不添加实例且跳过局域网扫描', async () => {
    const requestedUrls: string[] = []
    stubDiscoveryFetch([{
      host: '127.0.0.1',
      port: 6807,
    }], requestedUrls)
    const controller = new AbortController()
    controller.abort()

    const list = await autoDiscoverInstances(controller.signal)

    expect(list).toEqual([])
    expect(requestedUrls.some((u) => u.includes('192.168.'))).toBe(false)
  })
})
