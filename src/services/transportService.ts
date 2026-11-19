/**
 * 跨实例文档传送编排服务
 *
 * 职责：目标文件树准备、.sy.zip 导出→上传→导入→定位→移动的完整编排，以及目标端联动。
 * 网络传输层见 `@/services/targetClient`，实例探测见 `@/services/discovery`。
 */
import type { TargetInstanceConfig, TargetNotebook, TargetPathInfo } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'
import {
  cleanBaseUrl,
  createHeaders,
  isMixedContent,
  isStaleTokenError,
  postToTarget,
} from '@/services/targetClient'
import {
  autoDiscoverInstance,
  autoDiscoverInstances,
  checkIsSiyuanInstance,
  getLocalSiyuanPortsFromSystem,
  isCurrentInstance,
} from '@/services/discovery'
import { escapeSqlLiteral } from '@/utils/sql'

// 对外重导出传输层与探测模块的公开函数，保持既有引用路径 `@/services/transportService` 可用
export { cleanBaseUrl, createHeaders, isMixedContent, isStaleTokenError, postToTarget, STALE_TOKEN_HINT } from '@/services/targetClient'
export {
  autoDiscoverInstance,
  autoDiscoverInstances,
  checkIsSiyuanInstance,
  getLocalSiyuanPortsFromSystem,
  isCurrentInstance,
} from '@/services/discovery'

/**
 * 传送编排可选参数（超时与进度回调），未指定时使用安全默认值
 */
export interface TransportOptions {
  /** 导出包下载超时毫秒数，默认 120000 */
  downloadTimeoutMs?: number
  /** 上传导入超时毫秒数，默认 60000 */
  uploadTimeoutMs?: number
}

/** 导出包下载默认超时（批量导出包可能较大，取宽裕值） */
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120000
/** 上传导入默认超时（与内核代理转发路径一致） */
const DEFAULT_UPLOAD_TIMEOUT_MS = 60000

/**
 * 目标端已明确拒绝的上传失败（服务端返回了响应，或内核代理确认转发未送达）。
 * 与超时/网络中断不同：此类失败可断定目标端未导入，重试可安全地全新开始。
 */
class UploadRejectedError extends Error {}

/**
 * 带超时的二进制流下载（AbortController 中止），防止源端/网络挂起导致编排卡死
 */
async function fetchBlobWithTimeout(url: string, timeoutMs: number, errorMessage: string): Promise<Blob> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) {
      throw new Error(`${errorMessage}: ${res.status} ${res.statusText}`)
    }
    return await res.blob()
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`${errorMessage}超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 上传导出 zip 包到目标实例的 /api/import/importSY
 *
 * - Mixed Content（HTTPS 页面 → HTTP 目标）：直接通过内核代理转发；
 * - 常规场景：浏览器直接 FormData 上传，网络层失败（CORS/私网限制等 TypeError）
 *   时降级内核代理转发；超时中止属于"结果未知"（请求可能已到达并完成导入），
 *   不做降级重发，避免在目标端产生重复导入。
 */
async function uploadSYToTarget(
  targetUrl: string,
  token: string | undefined,
  zipBlob: Blob,
  filename: string,
  notebookId: string,
  toPath: string,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
): Promise<void> {
  const cleanUrl = cleanBaseUrl(targetUrl)

  // 若当前为 HTTPS 页面且目标为 HTTP，通过内核代理转发上传，避免 Mixed Content
  if (isMixedContent(cleanUrl)) {
    await uploadSYViaProxy(cleanUrl, token, zipBlob, filename, notebookId, toPath, timeoutMs)
    return
  }

  // 常规场景：浏览器直接 FormData 上传
  const formData = new FormData()
  formData.append('file', zipBlob, filename)
  formData.append('notebook', notebookId)
  formData.append('toPath', toPath)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${cleanUrl}/api/import/importSY`, {
      method: 'POST',
      headers: createHeaders(token),
      body: formData,
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new UploadRejectedError(`上传目标库失败: HTTP ${res.status}`)
    }

    const json = await res.json().catch(() => null)
    if (!json || json.code !== 0) {
      throw new UploadRejectedError(`目标库导入失败: ${json?.msg || '未知错误'}`)
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`上传目标库超时（${Math.round(timeoutMs / 1000)} 秒），请检查目标实例负载后重试`)
    }
    if (err instanceof UploadRejectedError) {
      throw err
    }
    if (err instanceof TypeError) {
      // 网络层失败（CORS/私网限制等请求未发出的场景）：降级内核代理转发
      await uploadSYViaProxy(cleanUrl, token, zipBlob, filename, notebookId, toPath, timeoutMs)
      return
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Mixed Content 场景下通过思源内核代理转发二进制 multipart 上传
 */
async function uploadSYViaProxy(
  cleanUrl: string,
  token: string | undefined,
  zipBlob: Blob,
  filename: string,
  notebookId: string,
  toPath: string,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
): Promise<void> {
  const boundary = `----WebKitFormBoundary${Math.random().toString(36).substring(2)}${Date.now().toString(36)}`
  const arrayBuffer = await zipBlob.arrayBuffer()
  const fileBytes = new Uint8Array(arrayBuffer)

  const encoder = new TextEncoder()
  const part1 = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="notebook"\r\n\r\n${notebookId}\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="toPath"\r\n\r\n${toPath}\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`,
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

  const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
    url: `${cleanUrl}/api/import/importSY`,
    method: 'POST',
    timeout: timeoutMs,
    contentType: `multipart/form-data; boundary=${boundary}`,
    payloadEncoding: 'base64',
    payload: base64Data,
    headers: headerPairs,
  })

  if (!proxyRes || proxyRes.code !== 0 || !proxyRes.data) {
    throw new UploadRejectedError(`内核转发上传失败: ${proxyRes?.msg || '未知错误'}`)
  }

  let importJson: any = null
  try {
    importJson = typeof proxyRes.data.body === 'string' ? JSON.parse(proxyRes.data.body) : proxyRes.data.body
  } catch {}

  if (!importJson || importJson.code !== 0) {
    throw new UploadRejectedError(`目标库导入失败: ${importJson?.msg || '未知错误'}`)
  }
}

/**
 * 测试与目标实例的连接，并获取其已打开的笔记本列表
 */
export async function fetchTargetNotebooks(
  baseUrl: string,
  token?: string,
): Promise<TargetNotebook[]> {
  const cleanUrl = cleanBaseUrl(baseUrl)
  if (!cleanUrl) {
    throw new Error('目标实例服务地址不能为空')
  }

  try {
    const res = await postToTarget(
      cleanUrl,
      '/api/notebook/lsNotebooks',
      {},
      createHeaders(token),
      8000,
    )

    if (!res.ok) {
      if (res.status === 401) {
        // 若为本机实例且携带了 Token 报错 401，尝试检测不带 Token 是否可直接访问
        if (token && (cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'))) {
          try {
            const retryWithoutToken = await postToTarget(cleanUrl, '/api/notebook/lsNotebooks', {}, {}, 3000)
            if (retryWithoutToken.ok && retryWithoutToken.data?.code === 0) {
              throw new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')
            }
          } catch (retryErr: any) {
            if (isStaleTokenError(retryErr)) {
              throw retryErr
            }
          }
        }
        throw new Error('API Token 鉴权失败 (HTTP 401)。请检查目标实例的 API Token 是否正确，或尝试清空 Token')
      }
      if (res.status === 0) {
        // status 0 表示请求未到达目标端（内核代理连接失败/本地中止），
        // 而非目标端返回了异常状态码，给出与直连失败一致的连接性文案
        throw new Error(`无法连接至目标实例 (${cleanUrl})，请确认目标实例已启动且端口正确`)
      }
      throw new Error(`HTTP 状态码异常: ${res.status}`)
    }

    const json = res.data
    if (!json || json.code !== 0) {
      throw new Error(json?.msg || '获取笔记本列表失败，请检查 API Token 是否正确')
    }

    const notebooks: any[] = json.data?.notebooks || []
    // 过滤未关闭的笔记本并映射返回
    return notebooks
      .filter((nb: any) => !nb.closed)
      .map((nb: any) => ({
        id: nb.id,
        name: nb.name,
        icon: nb.icon,
        closed: !!nb.closed,
      }))
  } catch (err: any) {
    if (err.name === 'TypeError' && err.message.includes('fetch')) {
      throw new Error(`无法连接至目标实例 (${cleanUrl})，请确认目标实例已启动且端口正确`)
    }
    throw err
  }
}

/**
 * 规范化保存路径格式，例如 "接收目录" -> "/接收目录", "/A/B/" -> "/A/B"
 */
export function normalizePath(pathStr?: string): string {
  if (!pathStr) return '/'
  let clean = pathStr.trim().replace(/\\/g, '/')
  if (!clean.startsWith('/')) {
    clean = '/' + clean
  }
  clean = clean.replace(/\/+/g, '/')
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1)
  }
  return clean
}

/**
 * 检查并在目标实例中自动按层级创建不存在的文档节点
 * 返回目标路径节点在目标实例中的 ID（若为根目录则返回 notebookId）
 */
export async function ensureTargetPathExists(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  targetPath: string,
): Promise<TargetPathInfo> {
  const normalized = normalizePath(targetPath)
  if (normalized === '/') {
    return { hpath: '/', targetID: notebookId, importToPath: '/' }
  }

  const parts = normalized.split('/').filter(Boolean)
  let currentPath = ''

  for (const part of parts) {
    currentPath += '/' + part

    // 1. 检查目标路径在目标实例中是否存在
    const checkRes = await postToTarget(
      baseUrl,
      '/api/filetree/getIDsByHPath',
      {
        notebook: notebookId,
        path: currentPath,
      },
      createHeaders(token),
    )

    let exists = false
    if (checkRes.ok) {
      const checkJson = checkRes.data
      if (checkJson && checkJson.code === 0 && Array.isArray(checkJson.data) && checkJson.data.length > 0) {
        exists = true
      }
    }

    // 2. 若不存在，在目标实例中创建该层级 Markdown 文档节点
    if (!exists) {
      const createRes = await postToTarget(
        baseUrl,
        '/api/filetree/createDocWithMd',
        {
          notebook: notebookId,
          path: currentPath,
          markdown: '',
        },
        createHeaders(token),
      )

      if (createRes.ok) {
        const createJson = createRes.data
        if (!createJson || createJson.code !== 0) {
          throw new Error(`在目标实例创建层次化文档 [${currentPath}] 失败: ${createJson?.msg || '未知错误'}`)
        }
        if (currentPath === normalized && createJson.data) {
          // 稍作缓冲，确保目标实例内核完成新建文档的底层事务
          await new Promise(resolve => setTimeout(resolve, 100))
          return {
            hpath: normalized,
            targetID: createJson.data,
            importToPath: '/',
          }
        }
      } else {
        throw new Error(`在目标实例创建层次化文档 [${currentPath}] 失败: HTTP ${createRes.status}`)
      }
    }
  }

  // 思源内核 importSY 仅接受根路径 '/' 作为导入目标，非根路径会导致 not found block by path
  const importToPath = '/'

  // 3. 目标路径节点已确保存在，优先使用 getIDsByHPath 获取目标节点 ID
  const getIDsRes = await postToTarget(
    baseUrl,
    '/api/filetree/getIDsByHPath',
    {
      notebook: notebookId,
      path: normalized,
    },
    createHeaders(token),
  )

  if (getIDsRes.ok) {
    const getIDsJson = getIDsRes.data
    if (getIDsJson && getIDsJson.code === 0 && Array.isArray(getIDsJson.data) && getIDsJson.data.length > 0) {
      return {
        hpath: normalized,
        targetID: getIDsJson.data[0],
        importToPath,
      }
    }
  }

  // 兜底查 SQL 获取目标节点 ID（思源 SQLite 的笔记本字段名为 box）
  const sqlRes = await postToTarget(
    baseUrl,
    '/api/query/sql',
    {
      stmt: `SELECT id FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND hpath='${escapeSqlLiteral(normalized)}' LIMIT 1`,
    },
    createHeaders(token),
  )

  if (sqlRes.ok) {
    const sqlJson = sqlRes.data
    if (sqlJson && sqlJson.code === 0 && Array.isArray(sqlJson.data) && sqlJson.data.length > 0) {
      return {
        hpath: normalized,
        targetID: sqlJson.data[0].id,
        importToPath,
      }
    }
  }

  return { hpath: normalized, targetID: notebookId, importToPath }
}

/**
 * 通过文档 ID 将传送的文档精确移动为目标父节点下的子文档
 */
export async function moveDocsByID(
  baseUrl: string,
  token: string | undefined,
  fromIDs: string[],
  toID: string,
): Promise<void> {
  if (!fromIDs.length || !toID) return

  const res = await postToTarget(
    baseUrl,
    '/api/filetree/moveDocsByID',
    {
      fromIDs,
      toID,
    },
    createHeaders(token),
  )

  if (!res.ok) {
    throw new Error(`移动文档失败: HTTP ${res.status}`)
  }

  const json = res.data
  if (json && json.code !== 0) {
    throw new Error(`移动文档为子节点失败: ${json.msg || '未知错误'}`)
  }
}

/**
 * 获取目标笔记本中指定标题的所有已有文档节点 ID 集合
 */
async function fetchTargetDocIdsByTitle(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  title: string,
): Promise<Set<string>> {
  const existingIds = new Set<string>()
  try {
    const sqlRes = await postToTarget(
      baseUrl,
      '/api/query/sql',
      {
        stmt: `SELECT id FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND content='${escapeSqlLiteral(title)}'`,
      },
      createHeaders(token),
    )
    if (sqlRes.ok) {
      const json = sqlRes.data
      if (json && json.code === 0 && Array.isArray(json.data)) {
        for (const row of json.data) {
          if (row?.id) {
            existingIds.add(row.id)
          }
        }
      }
    }
  } catch (e) {
    console.warn('获取目标库同名文档 ID 集合异常:', e)
  }
  return existingIds
}

/**
 * 轮询获取目标端刚刚导入的新文档节点（排除导入前已存在的 ID 集合）
 * @param baseUrl 目标端地址
 * @param token 鉴权 Token
 * @param notebookId 目标笔记本 ID
 * @param title 文档标题
 * @param excludeIds 导入前已存在的文档 ID 集合
 * @param timeoutMs 最大超时时间，默认 6000ms
 * @param intervalMs 轮询间隔时间，默认 200ms
 */
async function pollImportedDocNode(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  title: string,
  excludeIds: Set<string>,
  timeoutMs = 6000,
  intervalMs = 200,
): Promise<{ id: string, hpath: string }> {
  const startTime = Date.now()

  while (Date.now() - startTime < timeoutMs) {
    try {
      const sqlRes = await postToTarget(
        baseUrl,
        '/api/query/sql',
        {
          stmt: `SELECT id, hpath FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND content='${escapeSqlLiteral(title)}' ORDER BY updated DESC`,
        },
        createHeaders(token),
      )

      if (sqlRes.ok) {
        const json = sqlRes.data
        if (json && json.code === 0 && Array.isArray(json.data) && json.data.length > 0) {
          // 找到不在 excludeIds 中的新节点
          const newNode = json.data.find((row: any) => row?.id && !excludeIds.has(row.id))
          if (newNode) {
            return {
              id: newNode.id,
              hpath: newNode.hpath || `/${title}`,
            }
          }
        }
      }
    } catch (e) {
      console.warn('轮询目标端导入文档异常:', e)
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }

  throw new Error(`目标实例导入《${title}》后建立索引超时（超过 ${timeoutMs / 1000} 秒未检索到新文档节点）`)
}

/**
 * 获取目标端指定文档的最新人类可读路径 hpath
 */
async function getTargetDocHPath(
  baseUrl: string,
  token: string | undefined,
  docId: string,
): Promise<string> {
  try {
    const res = await postToTarget(
      baseUrl,
      '/api/filetree/getHPathByID',
      { id: docId },
      createHeaders(token),
    )
    if (res.ok) {
      const json = res.data
      if (json && json.code === 0 && typeof json.data === 'string') {
        return json.data
      }
    }
  } catch {
    // 降级使用 SQL 检索
  }

  try {
    const sqlRes = await postToTarget(
      baseUrl,
      '/api/query/sql',
      {
        stmt: `SELECT hpath FROM blocks WHERE id='${escapeSqlLiteral(docId)}' LIMIT 1`,
      },
      createHeaders(token),
    )
    if (sqlRes.ok) {
      const json = sqlRes.data
      if (json && json.code === 0 && json.data?.length > 0) {
        return json.data[0].hpath || ''
      }
    }
  } catch {}

  return ''
}

/**
 * 传送单篇文档到目标实例
 * 返回传送的文档在目标实例中的完整人类可读路径 hpath
 */
export async function transportDoc(
  docId: string,
  docTitle: string,
  config: TargetInstanceConfig,
  options?: TransportOptions,
): Promise<string> {
  const cleanUrl = cleanBaseUrl(config.targetUrl)
  if (!cleanUrl) {
    throw new Error('未配置目标实例地址，请在插件设置中填写')
  }
  if (!config.targetNotebookId) {
    throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
  }

  // 0. 确保目标保存路径存在（若不存在自动创建层次化文档，并获取目标的 targetID 及 importToPath）
  const targetInfo = await ensureTargetPathExists(
    cleanUrl,
    config.apiToken,
    config.targetNotebookId,
    config.targetPath || '/',
  )

  // 导入前记录目标库中同名文档已有的 ID 集合，以便导入后精确甄别新生成的 ID
  const existingDocIds = await fetchTargetDocIdsByTitle(
    cleanUrl,
    config.apiToken,
    config.targetNotebookId,
    docTitle,
  )

  // 1. 在当前实例触发导出为 .sy.zip
  const exportRes = await fetchSyncPost('/api/export/exportSY', { id: docId })
  if (exportRes.code !== 0 || !exportRes.data?.zip) {
    throw new Error(`导出文档失败: ${exportRes.msg || '未知错误'}`)
  }

  // 2. 获取内核导出的临时 zip 文件的二进制流（带超时，防止挂起导致编排卡死）
  const zipUrl = exportRes.data.zip
  const zipBlob = await fetchBlobWithTimeout(
    zipUrl,
    options?.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
    '下载导出包失败',
  )

  // 3. 上传至目标实例的 /api/import/importSY（支持 Mixed Content 自动代理与 CORS 降级）
  const safeTitle = (docTitle || 'document').replace(/[\\/:*?"<>|]/g, '_')
  await uploadSYToTarget(
    cleanUrl,
    config.apiToken,
    zipBlob,
    `${safeTitle}.sy.zip`,
    config.targetNotebookId,
    targetInfo.importToPath,
    options?.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
  )

  // 4. 轮询获取目标库真正刚导入生成的新文档节点
  const importedNode = await pollImportedDocNode(
    cleanUrl,
    config.apiToken,
    config.targetNotebookId,
    docTitle,
    existingDocIds,
  )

  let finalDocHPath = importedNode.hpath

  // 若目标保存位置不是根节点（即 targetID !== targetNotebookId），且尚未在该目标路径下，执行移动
  if (targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId) {
    const alreadyInTarget = finalDocHPath.startsWith(targetInfo.hpath + '/')
    if (!alreadyInTarget) {
      await moveDocsByID(cleanUrl, config.apiToken, [importedNode.id], targetInfo.targetID)
      await new Promise(resolve => setTimeout(resolve, 150))

      const updatedHPath = await getTargetDocHPath(cleanUrl, config.apiToken, importedNode.id)
      if (updatedHPath) {
        finalDocHPath = updatedHPath
      } else {
        finalDocHPath = `${targetInfo.hpath}/${docTitle}`
      }
    }
  }

  // 5. 联动优化：重载目标端文件树与界面，并推送包含准确保存路径的通知
  await notifyAndReload(cleanUrl, config, docTitle, finalDocHPath)
  return finalDocHPath
}

/**
 * 批量传送多篇文档到目标实例
 */
export async function transportDocs(
  docIds: string[],
  config: TargetInstanceConfig,
  options?: TransportOptions,
): Promise<string> {
  if (!docIds.length) return '/'
  if (docIds.length === 1) {
    const sqlRes = await fetchSyncPost('/api/query/sql', {
      stmt: `SELECT content FROM blocks WHERE id = '${docIds[0]}' LIMIT 1`,
    })
    const docTitle = sqlRes.data?.[0]?.content || `文档_${docIds[0]}`
    return transportDoc(docIds[0], docTitle, config)
  }

  const cleanUrl = cleanBaseUrl(config.targetUrl)
  if (!cleanUrl) {
    throw new Error('未配置目标实例地址，请在插件设置中填写')
  }
  if (!config.targetNotebookId) {
    throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
  }

  // 0. 确保目标保存路径存在（若不存在自动创建层次化文档，并获取目标的 targetID 及 importToPath）
  const targetInfo = await ensureTargetPathExists(
    cleanUrl,
    config.apiToken,
    config.targetNotebookId,
    config.targetPath || '/',
  )

  // 获取源端待传送文档的标题列表
  const docTitles: string[] = []
  for (const id of docIds) {
    try {
      const sqlRes = await fetchSyncPost('/api/query/sql', {
        stmt: `SELECT content FROM blocks WHERE id = '${escapeSqlLiteral(id)}' LIMIT 1`,
      })
      docTitles.push(sqlRes.data?.[0]?.content || '')
    } catch {
      docTitles.push('')
    }
  }

  // 记录目标端在导入前已存在的同名文档 ID 集合
  const existingIdsMap = new Map<string, Set<string>>()
  for (const title of docTitles) {
    if (title && !existingIdsMap.has(title)) {
      const ids = await fetchTargetDocIdsByTitle(
        cleanUrl,
        config.apiToken,
        config.targetNotebookId,
        title,
      )
      existingIdsMap.set(title, ids)
    }
  }

  // 1. 在当前实例触发批量导出
  const exportRes = await fetchSyncPost('/api/export/exportSYs', { ids: docIds })
  if (exportRes.code !== 0 || !exportRes.data?.zip) {
    throw new Error(`批量导出文档失败: ${exportRes.msg || '未知错误'}`)
  }

  // 2. 获取内核导出的临时 zip 文件的二进制流（带超时，防止挂起导致编排卡死）
  const zipUrl = exportRes.data.zip
  const zipBlob = await fetchBlobWithTimeout(
    zipUrl,
    options?.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
    '下载批量导出包失败',
  )

  // 3. 上传至目标实例的 /api/import/importSY（支持 Mixed Content 自动代理与 CORS 降级）
  await uploadSYToTarget(
    cleanUrl,
    config.apiToken,
    zipBlob,
    `batch_docs_${Date.now()}.sy.zip`,
    config.targetNotebookId,
    targetInfo.importToPath,
    options?.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
  )

  // 4. 若目标保存位置不是根节点，解析目标端真正新生成的所有文档 ID 并批量移动
  if (targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId) {
    const targetDocIdsToMove: string[] = []

    for (const title of docTitles) {
      if (!title) continue
      const excludeIds = existingIdsMap.get(title) || new Set<string>()
      try {
        const node = await pollImportedDocNode(
          cleanUrl,
          config.apiToken,
          config.targetNotebookId,
          title,
          excludeIds,
          4000,
        )
        targetDocIdsToMove.push(node.id)
        // 记录已找到的 ID，防止批量中有同名文档时重复匹配
        excludeIds.add(node.id)
      } catch (e) {
        console.warn(`批量传送解析目标文档 [${title}] 失败:`, e)
      }
    }

    if (targetDocIdsToMove.length > 0) {
      await moveDocsByID(cleanUrl, config.apiToken, targetDocIdsToMove, targetInfo.targetID)
    }
  }

  const titleDesc = `共 ${docIds.length} 篇文档`
  const finalLocation = targetInfo.hpath

  // 5. 联动优化：重载目标端文件树并推送消息提示
  await notifyAndReload(cleanUrl, config, titleDesc, finalLocation)
  return finalLocation
}

/**
 * 目标实例联动：刷新文件树与弹出推送通知
 */
async function notifyAndReload(
  cleanUrl: string,
  config: TargetInstanceConfig,
  titleDesc: string,
  finalHPath?: string,
): Promise<void> {
  const headers = createHeaders(config.apiToken)

  // 仅无感刷新目标端文件树，避免 reloadUI 触发整体界面重载/闪烁
  if (config.autoReloadTree) {
    postToTarget(cleanUrl, '/api/ui/reloadFiletree', {}, headers).catch(() => {})
  }

  if (config.remoteNotify) {
    const notebookName = config.targetNotebookName || '默认笔记本'
    const fullLocation = finalHPath ? `${notebookName}${finalHPath}` : `${notebookName}${config.targetPath || '/'}`
    postToTarget(cleanUrl, '/api/notification/pushMsg', {
      msg: `已接收传送文档：《${titleDesc}》\n保存位置：${fullLocation}`,
      timeout: 7000,
    }, headers).catch(() => {})
  }
}

/**
 * 兼容门面：保持重构前 `TransportService.xxx` 的静态调用方式不变。
 * 原实现为单一巨型静态类，现已按「传输层 / 探测 / 编排」拆分为独立模块；
 * 新代码建议直接使用上方导出的模块函数。
 */
export class TransportService {
  public static readonly escapeSqlLiteral = escapeSqlLiteral
  public static readonly cleanBaseUrl = cleanBaseUrl
  public static readonly isMixedContent = isMixedContent
  public static readonly postToTarget = postToTarget
  public static readonly fetchTargetNotebooks = fetchTargetNotebooks
  public static readonly normalizePath = normalizePath
  public static readonly ensureTargetPathExists = ensureTargetPathExists
  public static readonly moveDocsByID = moveDocsByID
  public static readonly transportDoc = transportDoc
  public static readonly transportDocs = transportDocs
  public static readonly checkIsSiyuanInstance = checkIsSiyuanInstance
  public static readonly getLocalSiyuanPortsFromSystem = getLocalSiyuanPortsFromSystem
  public static readonly isCurrentInstance = isCurrentInstance
  public static readonly autoDiscoverInstances = autoDiscoverInstances
  public static readonly autoDiscoverInstance = autoDiscoverInstance
}
