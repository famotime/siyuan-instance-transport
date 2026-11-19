/**
 * 目标实例 HTTP 传输层
 *
 * 负责与目标思源实例的安全 POST 通信：
 * 1. Mixed Content（HTTPS 页面 → HTTP 目标）场景：直接通过思源内核 forwardProxy 代理转发；
 * 2. 非 Mixed Content 场景：优先浏览器原生 fetch，遭遇 CORS/私网限制时无缝降级内核代理。
 */
import { fetchSyncPost } from 'siyuan'

/**
 * 残留旧 Token 导致 401 的容错提示子串。
 * `fetchTargetNotebooks` 在该场景抛出的引导错误消息中包含此子串，
 * 各调用方（编排层、设置面板、自动重探测）据此判定是否清空 Token 后重试。
 */
export const STALE_TOKEN_HINT = '清空 API Token'

/**
 * 判断错误是否为"目标实例未开启鉴权但携带了不匹配的旧 Token"的容错场景
 */
export function isStaleTokenError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false
  }
  const message = (err as { message?: unknown }).message
  return typeof message === 'string' && message.includes(STALE_TOKEN_HINT)
}

/**
 * 清理 URL 末尾斜杠
 */
export function cleanBaseUrl(url: string): string {
  return (url || '').trim().replace(/\/+$/, '')
}

/**
 * 构造包含鉴权 Token 的请求头
 */
export function createHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (token && token.trim()) {
    headers.Authorization = `Token ${token.trim()}`
  }
  return headers
}

/**
 * 判断目标 URL 在当前页面环境下是否属于混合内容（Mixed Content）
 * 即：当前页面是通过 HTTPS 协议加载，而目标资源是明文 HTTP 协议
 */
export function isMixedContent(targetUrl: string): boolean {
  if (typeof window === 'undefined') return false
  const isCurrentHttps = window.location.protocol === 'https:'
  const isTargetHttp = /^http:\/\//i.test((targetUrl || '').trim())
  return isCurrentHttps && isTargetHttp
}

/**
 * 向目标思源实例安全发送 POST API 请求
 * 1. 若当前页面为 HTTPS 且目标为 HTTP（Mixed Content 场景）：自动通过思源内核 /api/network/forwardProxy 代理转发，彻底杜绝浏览器控制台 Mixed Content 报错；
 * 2. 非 Mixed Content 场景：优先使用浏览器原生 fetch；若遭遇跨域 (CORS) 或私网限制，自动无缝降级至内核代理转发。
 */
export async function postToTarget(
  targetUrl: string,
  apiPath: string,
  payload: any = {},
  headers: Record<string, string> = {},
  timeoutMs = 5000,
  signal?: AbortSignal,
): Promise<{ ok: boolean, status: number, data: any }> {
  const cleanUrl = cleanBaseUrl(targetUrl)
  const fullUrl = `${cleanUrl}${apiPath}`

  // 命中 Mixed Content 限制时，直接走思源内核代理，避免浏览器抛出红色控制台错误
  if (isMixedContent(cleanUrl)) {
    return postViaKernelProxy(fullUrl, payload, headers, timeoutMs)
  }

  // 非 Mixed Content 场景：优先直接使用 fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  // 外部信号中止时联动内部 controller；用后必须移除监听，
  // 否则局域网扫描等单 signal 高频调用场景会持续堆积监听器
  const forwardAbort = () => controller.abort()
  if (signal) {
    signal.addEventListener('abort', forwardAbort, { once: true })
  }

  try {
    const res = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    let json: any = null
    try {
      json = await res.json()
    } catch {
      // 非 JSON 响应保持为 null
    }

    return {
      ok: res.ok,
      status: res.status,
      data: json,
    }
  } catch {
    // 原生 fetch 失败（如触发 CORS 或网络阻断），尝试通过内核代理兜底
    if (signal?.aborted) {
      return {
        ok: false,
        status: 0,
        data: null,
      }
    }
    return postViaKernelProxy(fullUrl, payload, headers, timeoutMs)
  } finally {
    clearTimeout(timer)
    if (signal) {
      signal.removeEventListener('abort', forwardAbort)
    }
  }
}

/**
 * 通过思源内核自带的 /api/network/forwardProxy 发起代理转发
 */
async function postViaKernelProxy(
  destUrl: string,
  payload: any,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ ok: boolean, status: number, data: any }> {
  try {
    const headerPairs: Array<Record<string, string>> = []
    for (const [k, v] of Object.entries(headers)) {
      headerPairs.push({ [k]: v })
    }

    const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
      url: destUrl,
      method: 'POST',
      timeout: timeoutMs,
      contentType: 'application/json',
      headers: headerPairs,
      payload: payload || {},
    })

    if (proxyRes && proxyRes.code === 0 && proxyRes.data) {
      const {
        status,
        body,
      } = proxyRes.data
      let parsedBody: any = null
      try {
        parsedBody = typeof body === 'string' ? JSON.parse(body) : body
      } catch {
        parsedBody = body
      }
      return {
        ok: status >= 200 && status < 300,
        status: status || 200,
        data: parsedBody,
      }
    }
  } catch {
    // 代理异常静默失败
  }
  return {
    ok: false,
    status: 0,
    data: null,
  }
}
