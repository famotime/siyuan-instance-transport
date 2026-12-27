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

/**
 * 解析思源内核 `/api/file/getFile` 可能在 HTTP 200/202 下返回的 JSON 业务错误体
 * （正常 AV JSON 会包含 `spec` 或 `keyValues`，避免误判）
 */
export function parseGetFileBusinessError(text: string): { code: number, msg: string } | null {
  try {
    const maybeErr = JSON.parse(text)
    if (
      maybeErr
      && typeof maybeErr === 'object'
      && typeof maybeErr.code === 'number'
      && maybeErr.code < 0
      && 'msg' in maybeErr
      && !('spec' in maybeErr)
      && !('keyValues' in maybeErr)
    ) {
      return {
        code: maybeErr.code,
        msg: typeof maybeErr.msg === 'string' && maybeErr.msg ? maybeErr.msg : `错误码 ${maybeErr.code}`,
      }
    }
  } catch {
    // 非 JSON 文本视为正常内容
  }
  return null
}

/**
 * 通过思源内核 `/api/network/forwardProxy` 转发二进制 multipart/form-data 上传请求
 */
export async function postMultipartViaKernelProxy(options: {
  destUrl: string
  token?: string
  fields: Array<{ name: string, value: string }>
  file: {
    fieldName: string
    filename: string
    blob: Blob
    contentType?: string
  }
  timeoutMs: number
}): Promise<{ ok: boolean, status: number, data: any, errorMsg?: string }> {
  const {
    destUrl,
    token,
    fields,
    file,
    timeoutMs,
  } = options
  const boundary = `----WebKitFormBoundary${Math.random().toString(36).substring(2)}${Date.now().toString(36)}`
  const arrayBuffer = await file.blob.arrayBuffer()
  const fileBytes = new Uint8Array(arrayBuffer)
  const contentType = file.contentType || file.blob.type || 'application/octet-stream'

  const encoder = new TextEncoder()
  const fieldsPart = fields
    .map(({
      name,
      value,
    }) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
    .join('')
  const part1 = encoder.encode(
    `${fieldsPart}--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  )
  const part2 = encoder.encode(`\r\n--${boundary}--\r\n`)

  const totalLen = part1.length + fileBytes.length + part2.length
  const combined = new Uint8Array(totalLen)
  combined.set(part1, 0)
  combined.set(fileBytes, part1.length)
  combined.set(part2, part1.length + fileBytes.length)

  let binary = ''
  const chunkSize = 8192
  for (let i = 0; i < combined.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(combined.subarray(i, i + chunkSize)))
  }
  const base64Data = btoa(binary)

  const headerPairs: Array<Record<string, string>> = []
  if (token && token.trim()) {
    headerPairs.push({ Authorization: `Token ${token.trim()}` })
  }

  try {
    const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
      url: destUrl,
      method: 'POST',
      timeout: timeoutMs,
      contentType: `multipart/form-data; boundary=${boundary}`,
      payloadEncoding: 'base64',
      payload: base64Data,
      headers: headerPairs,
    })

    if (!proxyRes || proxyRes.code !== 0 || !proxyRes.data) {
      return {
        ok: false,
        status: 0,
        data: null,
        errorMsg: proxyRes?.msg || '内核代理转发失败',
      }
    }

    let parsedBody: any = null
    try {
      parsedBody = typeof proxyRes.data.body === 'string' ? JSON.parse(proxyRes.data.body) : proxyRes.data.body
    } catch {
      // 非 JSON 响应保持为 null
    }

    return {
      ok: true,
      status: proxyRes.data.status || 200,
      data: parsedBody,
    }
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      errorMsg: err?.message || String(err),
    }
  }
}

/**
 * 从目标思源实例读取指定工作空间文件（/api/file/getFile）
 * 返回原始文本内容及 HTTP 状态码；Mixed Content 场景自动经由内核代理转发。
 */
export async function getFileFromTarget(
  targetUrl: string,
  token: string | undefined,
  filePath: string,
  timeoutMs = 10000,
): Promise<{ ok: boolean, status: number, text: string, errorMsg?: string }> {
  const cleanUrl = cleanBaseUrl(targetUrl)
  const fullUrl = `${cleanUrl}/api/file/getFile`
  const headers = createHeaders(token)

  if (isMixedContent(cleanUrl)) {
    return getFileViaKernelProxy(fullUrl, filePath, headers, timeoutMs)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ path: filePath }),
      signal: controller.signal,
    })

    const text = await res.text()
    if (!res.ok) {
      let errorMsg: string | undefined
      try {
        const errJson = JSON.parse(text)
        errorMsg = errJson?.msg
      } catch {}
      return {
        ok: false,
        status: res.status,
        text: '',
        errorMsg,
      }
    }

    // 思源内核 /api/file/getFile 在业务失败时（如加密限制 -3）可能返回 HTTP 202/200 JSON 错误体
    const bizErr = parseGetFileBusinessError(text)
    if (bizErr) {
      return {
        ok: false,
        status: res.status,
        text: '',
        errorMsg: bizErr.msg,
      }
    }

    return {
      ok: true,
      status: res.status,
      text,
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        text: '',
        errorMsg: `读取文件超时（${Math.round(timeoutMs / 1000)} 秒）`,
      }
    }
    return getFileViaKernelProxy(fullUrl, filePath, headers, timeoutMs)
  } finally {
    clearTimeout(timer)
  }
}

async function getFileViaKernelProxy(
  destUrl: string,
  filePath: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ ok: boolean, status: number, text: string, errorMsg?: string }> {
  try {
    const headerPairs = Object.entries(headers).map(([k, v]) => ({ [k]: v }))
    const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
      url: destUrl,
      method: 'POST',
      timeout: timeoutMs,
      contentType: 'application/json',
      headers: headerPairs,
      payload: { path: filePath },
    })

    if (proxyRes && proxyRes.code === 0 && proxyRes.data) {
      const {
        status,
        body,
      } = proxyRes.data
      const text = typeof body === 'string' ? body : JSON.stringify(body ?? '')
      if (status >= 200 && status < 300) {
        const bizErr = parseGetFileBusinessError(text)
        if (bizErr) {
          return {
            ok: false,
            status,
            text: '',
            errorMsg: bizErr.msg,
          }
        }
        return {
          ok: true,
          status: status || 200,
          text,
        }
      }
      return {
        ok: false,
        status: status || 0,
        text: '',
      }
    }
  } catch {
    // 静默失败由调用方处理
  }
  return {
    ok: false,
    status: 0,
    text: '',
  }
}

/**
 * 向目标思源实例写入指定工作空间文件（/api/file/putFile）
 * 支持 Mixed Content 自动经由内核代理转发 multipart/form-data。
 */
export async function putFileToTarget(
  targetUrl: string,
  token: string | undefined,
  filePath: string,
  content: Blob | string,
  filename: string,
  timeoutMs = 30000,
): Promise<{ ok: boolean, status: number, errorMsg?: string }> {
  const cleanUrl = cleanBaseUrl(targetUrl)
  const blob = typeof content === 'string'
    ? new Blob([content], { type: 'application/json' })
    : content

  if (isMixedContent(cleanUrl)) {
    return putFileViaKernelProxy(cleanUrl, token, filePath, blob, filename, timeoutMs)
  }

  const formData = new FormData()
  formData.append('path', filePath)
  formData.append('isDir', 'false')
  formData.append('modTime', String(Date.now()))
  formData.append('file', blob, filename)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${cleanUrl}/api/file/putFile`, {
      method: 'POST',
      headers: createHeaders(token),
      body: formData,
      signal: controller.signal,
    })

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        errorMsg: `HTTP ${res.status}`,
      }
    }

    const json = await res.json().catch(() => null)
    if (!json || json.code !== 0) {
      return {
        ok: false,
        status: res.status,
        errorMsg: json?.msg || '未知错误',
      }
    }

    return {
      ok: true,
      status: res.status,
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        errorMsg: `写入文件超时（${Math.round(timeoutMs / 1000)} 秒）`,
      }
    }
    if (err instanceof TypeError) {
      return putFileViaKernelProxy(cleanUrl, token, filePath, blob, filename, timeoutMs)
    }
    return {
      ok: false,
      status: 0,
      errorMsg: err?.message || String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function putFileViaKernelProxy(
  cleanUrl: string,
  token: string | undefined,
  filePath: string,
  blob: Blob,
  filename: string,
  timeoutMs: number,
): Promise<{ ok: boolean, status: number, errorMsg?: string }> {
  const proxyRes = await postMultipartViaKernelProxy({
    destUrl: `${cleanUrl}/api/file/putFile`,
    token,
    fields: [
      {
        name: 'path',
        value: filePath,
      },
      {
        name: 'isDir',
        value: 'false',
      },
      {
        name: 'modTime',
        value: String(Date.now()),
      },
    ],
    file: {
      fieldName: 'file',
      filename,
      blob,
    },
    timeoutMs,
  })

  if (!proxyRes.ok) {
    return {
      ok: false,
      status: proxyRes.status,
      errorMsg: proxyRes.errorMsg || '内核代理转发失败',
    }
  }

  const putJson = proxyRes.data
  if (!putJson || putJson.code !== 0) {
    return {
      ok: false,
      status: proxyRes.status || 0,
      errorMsg: putJson?.msg || '目标实例写入文件失败',
    }
  }

  return {
    ok: true,
    status: proxyRes.status || 200,
  }
}
