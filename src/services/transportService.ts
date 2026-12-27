/**
 * 跨实例文档传送编排服务
 *
 * 职责：.sy.zip 导出包下载→上传→幂等尝试状态机→单篇/批量编排。
 * 网络传输层见 `@/services/targetClient`，实例探测见 `@/services/discovery`，
 * 目标笔记本/路径/节点轮询与联动通知见 `@/services/targetTree`。
 */
import type { TargetInstanceConfig } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'
import {
  autoDiscoverInstances,
  checkIsSiyuanInstance,
  getLocalSiyuanPortsFromSystem,
  isCurrentInstance,
} from '@/services/discovery'
import {
  cleanBaseUrl,
  createHeaders,
  isMixedContent,
  postMultipartViaKernelProxy,
  postToTarget,
} from '@/services/targetClient'
import {
  ensureTargetPathExists,
  fetchTargetDocIdsByTitle,
  fetchTargetNotebooks,
  moveDocsByID,
  normalizePath,
  notifyAndReload,
  pollImportedDocNode,
  pollMovedDocHPath,
} from '@/services/targetTree'
import { escapeSqlLiteral } from '@/utils/sql'

export {
  autoDiscoverInstances,
  checkIsSiyuanInstance,
  getLocalSiyuanPortsFromSystem,
  isCurrentInstance,
} from '@/services/discovery'
// 对外重导出传输层、探测与目标文件树模块的公开函数，保持既有引用路径 `@/services/transportService` 可用
export {
  cleanBaseUrl,
  createHeaders,
  getFileFromTarget,
  isMixedContent,
  isStaleTokenError,
  postToTarget,
  putFileToTarget,
  STALE_TOKEN_HINT,
} from '@/services/targetClient'
export {
  ensureTargetPathExists,
  fetchTargetNotebooks,
  moveDocsByID,
  normalizePath,
} from '@/services/targetTree'

/**
 * 传送编排可选参数（超时与进度回调），未指定时使用安全默认值
 */
export interface TransportOptions {
  /** 导出包下载超时毫秒数，默认 120000 */
  downloadTimeoutMs?: number
  /** 上传导入超时毫秒数，默认 60000 */
  uploadTimeoutMs?: number
  /** 上传成功后定位新文档节点的轮询超时毫秒数，单篇默认 6000 */
  pollTimeoutMs?: number
  /** 轮询间隔毫秒数，默认 200 */
  pollIntervalMs?: number
  /** 重试时甄别上次导入结果的短轮询超时毫秒数，默认 3000 */
  recoverTimeoutMs?: number
  /** 移动文档后轮询验证最新 hpath 的超时毫秒数，默认 2000 */
  movePollTimeoutMs?: number
  /** 批量传送进度回调（文本将原地更新到进度消息） */
  onProgress?: (text: string) => void
  /** 导入并定位新文档后、通知完成前的扩展钩子（用于数据库覆盖重绑等后置处理） */
  onAfterImport?: (importedDocIds: string[]) => Promise<void>
}

/**
 * 导入尝试记录（模块级会话状态，支撑重试幂等）
 *
 * 一次传送若在「上传 → 定位 → 移动」任一环节失败后重试，直接重新导出上传会在
 * 目标端产生重复文档。此表按（目标地址|目标笔记本|源文档标识）记录已执行的导入
 * 进度，使重试能够跳过已完成的阶段：
 * - `uploading`：上传结果未知（超时/网络中断，请求可能已到达并完成导入），重试时
 *   先短暂轮询甄别；
 * - `uploaded`：上传已完成，重试只需用原始快照重新定位并继续移动。
 * 仅存于内存，页面刷新即清空；跨会话的重试仍会完整重跑。
 */
interface ImportAttemptRecord {
  phase: 'uploading' | 'uploaded'
  /** title -> 导入前已存在的同名文档 ID 集合（甄别快照，跨重试保持不变） */
  excludeIdsMap: Map<string, Set<string>>
  /** 记录创建时间，超过 TTL 视为过期 */
  timestamp: number
}

const IMPORT_ATTEMPT_TTL_MS = 5 * 60 * 1000
const importAttempts = new Map<string, ImportAttemptRecord>()

/**
 * 清空导入尝试记录（供测试与需要强制全新重传的场景使用）
 */
export function resetImportAttempts(): void {
  importAttempts.clear()
}

/** 取出未过期的导入尝试记录（过期记录就地清除） */
function getFreshImportAttempt(key: string): ImportAttemptRecord | undefined {
  const attempt = importAttempts.get(key)
  if (attempt && Date.now() - attempt.timestamp > IMPORT_ATTEMPT_TTL_MS) {
    importAttempts.delete(key)
    return undefined
  }
  return attempt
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
 * 校验传送配置的基础必填项，返回归一化后的目标 URL
 */
function validateTransportConfig(config: TargetInstanceConfig): string {
  const cleanUrl = cleanBaseUrl(config.targetUrl)
  if (!cleanUrl) {
    throw new Error('未配置目标实例地址，请在插件设置中填写')
  }
  if (!config.targetNotebookId) {
    throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
  }
  return cleanUrl
}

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
  const proxyRes = await postMultipartViaKernelProxy({
    destUrl: `${cleanUrl}/api/import/importSY`,
    token,
    fields: [
      {
        name: 'notebook',
        value: notebookId,
      },
      {
        name: 'toPath',
        value: toPath,
      },
    ],
    file: {
      fieldName: 'file',
      filename,
      blob: zipBlob,
      contentType: 'application/zip',
    },
    timeoutMs,
  })

  if (!proxyRes.ok) {
    throw new UploadRejectedError(`内核转发上传失败: ${proxyRes.errorMsg || '未知错误'}`)
  }

  const importJson = proxyRes.data
  if (!importJson || importJson.code !== 0) {
    throw new UploadRejectedError(`目标库导入失败: ${importJson?.msg || '未知错误'}`)
  }
}

/**
 * 公共阶段：下载源端导出包 → 记录导入尝试（上传前）→ 上传至目标实例
 *
 * 上传被目标端明确拒绝（`UploadRejectedError`）时清除尝试记录允许全新重试；
 * 超时或网络中断属于"结果未知"，保留记录供重试时优先甄别避免重复导入。
 */
async function downloadAndUploadSY(params: {
  attemptKey: string
  existingAttempt?: ImportAttemptRecord
  excludeIdsMap: Map<string, Set<string>>
  zipUrl: string
  filename: string
  cleanUrl: string
  config: TargetInstanceConfig
  importToPath: string
  downloadErrorLabel: string
  options?: TransportOptions
}): Promise<ImportAttemptRecord> {
  const {
    attemptKey,
    excludeIdsMap,
    zipUrl,
    filename,
    cleanUrl,
    config,
    importToPath,
    downloadErrorLabel,
    options,
  } = params

  const zipBlob = await fetchBlobWithTimeout(
    zipUrl,
    options?.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
    downloadErrorLabel,
  )

  const attempt = params.existingAttempt ?? {
    phase: 'uploading',
    excludeIdsMap,
    timestamp: Date.now(),
  }
  if (!params.existingAttempt) {
    importAttempts.set(attemptKey, attempt)
  }

  try {
    await uploadSYToTarget(
      cleanUrl,
      config.apiToken,
      zipBlob,
      filename,
      config.targetNotebookId,
      importToPath,
      options?.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
    )
  } catch (err) {
    if (err instanceof UploadRejectedError) {
      importAttempts.delete(attemptKey)
    }
    throw err
  }
  attempt.phase = 'uploaded'
  return attempt
}

/**
 * 传送单篇文档到目标实例
 * 返回传送的文档在目标实例中的完整人类可读路径 hpath
 *
 * 编排阶段：路径就绪 → 快照 → 导出 → 下载 → 上传 → 定位 → 移动 → 通知。
 * 以"已导入"为分水岭：导入完成后的失败走恢复路径（重新定位 + 移动），
 * 重试不会重新导出上传，避免在目标端产生重复文档。
 */
export async function transportDoc(
  docId: string,
  docTitle: string,
  config: TargetInstanceConfig,
  options?: TransportOptions,
): Promise<string> {
  const cleanUrl = validateTransportConfig(config)

  // 幂等键：同一（目标|笔记本|源文档）的重试复用导入进度
  const attemptKey = `doc|${cleanUrl}|${config.targetNotebookId}|${docId}`
  let attempt = getFreshImportAttempt(attemptKey)

  // 0. 确保目标保存路径存在（幂等：已存在则直接命中）
  const targetInfo = await ensureTargetPathExists(
    cleanUrl,
    config.apiToken,
    config.targetNotebookId,
    config.targetPath || '/',
  )

  // 导入前记录目标库中同名文档已有的 ID 集合，以便导入后精确甄别新生成的 ID。
  // 重试时必须复用上次尝试的快照：重新快照会把上次导入的文档误判为存量，
  // 导致孤儿文档永远无法被定位
  const excludeIds = attempt
    ? (attempt.excludeIdsMap.get(docTitle) ?? new Set<string>())
    : await fetchTargetDocIdsByTitle(cleanUrl, config.apiToken, config.targetNotebookId, docTitle)

  // 重试路径：先甄别上次尝试是否已在目标端完成导入
  let importedNode: { id: string, hpath: string } | null = null
  if (attempt) {
    const locateTimeoutMs = attempt.phase === 'uploaded'
      ? (options?.pollTimeoutMs ?? 6000)
      : (options?.recoverTimeoutMs ?? 3000)
    try {
      importedNode = await pollImportedDocNode(
        cleanUrl,
        config.apiToken,
        config.targetNotebookId,
        docTitle,
        new Set(excludeIds),
        locateTimeoutMs,
        options?.pollIntervalMs ?? 200,
      )
      attempt.phase = 'uploaded'
    } catch (locateErr) {
      if (attempt.phase === 'uploaded') {
        // 已确认上传完成但索引迟迟不可见：保留记录交由上层重试继续定位
        throw locateErr
      }
      // 上传结果未知且短轮询未命中：视为导入未发生，走全新导出上传
    }
  }

  if (!importedNode) {
    // 1. 在当前实例触发导出为 .sy.zip
    const exportRes = await fetchSyncPost('/api/export/exportSY', { id: docId })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2-3. 下载导出包并上传至目标实例（支持 Mixed Content 代理、CORS 降级与幂等尝试记录）
    const safeTitle = (docTitle || 'document').replace(/[\\/:*?"<>|]/g, '_')
    attempt = await downloadAndUploadSY({
      attemptKey,
      existingAttempt: attempt,
      excludeIdsMap: new Map([[docTitle, excludeIds]]),
      zipUrl: exportRes.data.zip,
      filename: `${safeTitle}.sy.zip`,
      cleanUrl,
      config,
      importToPath: targetInfo.importToPath,
      downloadErrorLabel: '下载导出包失败',
      options,
    })

    // 4. 轮询获取目标库真正刚导入生成的新文档节点
    importedNode = await pollImportedDocNode(
      cleanUrl,
      config.apiToken,
      config.targetNotebookId,
      docTitle,
      new Set(excludeIds),
      options?.pollTimeoutMs ?? 6000,
      options?.pollIntervalMs ?? 200,
    )
  }

  let finalDocHPath = importedNode.hpath

  // 若目标保存位置不是根节点（即 targetID !== targetNotebookId），且尚未在该目标路径下，执行移动
  if (targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId) {
    const alreadyInTarget = finalDocHPath.startsWith(`${targetInfo.hpath}/`)
    if (!alreadyInTarget) {
      await moveDocsByID(cleanUrl, config.apiToken, [importedNode.id], targetInfo.targetID)

      // 轮询验证移动结果，不再依赖固定 sleep 的时序赌注（SM-17）
      const updatedHPath = await pollMovedDocHPath(
        cleanUrl,
        config.apiToken,
        importedNode.id,
        targetInfo.hpath,
        options?.movePollTimeoutMs ?? 2000,
        options?.pollIntervalMs ?? 200,
      )
      finalDocHPath = updatedHPath || `${targetInfo.hpath}/${docTitle}`
    }
  }

  // 4.5. 执行导入后置钩子（例如属性视图覆盖、备份与重绑）
  if (options?.onAfterImport) {
    await options.onAfterImport([importedNode.id])
  }

  // 5. 联动优化：重载目标端文件树与界面，并推送包含准确保存路径的通知
  await notifyAndReload(cleanUrl, config, docTitle, finalDocHPath)
  // 编排全部完成，清除尝试记录
  importAttempts.delete(attemptKey)
  return finalDocHPath
}

/**
 * 批量传送多篇文档到目标实例
 *
 * 与单篇编排共享阶段状态机：importSY 导入整包 zip 为原子操作（全部导入或全部
 * 未导入），重试甄别只需并行探测任一标题即可判定导入是否发生。部分标题定位
 * 失败时通过进度回调如实报告，全部定位失败且目标非根时按失败抛出。
 */
export async function transportDocs(
  docIds: string[],
  config: TargetInstanceConfig,
  options?: TransportOptions,
): Promise<string> {
  if (!docIds.length) return '/'
  if (docIds.length === 1) {
    const sqlRes = await fetchSyncPost('/api/query/sql', {
      stmt: `SELECT content FROM blocks WHERE id = '${escapeSqlLiteral(docIds[0])}' LIMIT 1`,
    })
    const docTitle = sqlRes.data?.[0]?.content || `文档_${docIds[0]}`
    return transportDoc(docIds[0], docTitle, config, options)
  }

  const cleanUrl = validateTransportConfig(config)
  const attemptKey = `batch|${cleanUrl}|${config.targetNotebookId}|${[...docIds].sort().join(',')}`
  let attempt = getFreshImportAttempt(attemptKey)

  // 0. 确保目标保存路径存在（幂等：已存在则直接命中）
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

  // 记录目标端在导入前已存在的同名文档 ID 集合（重试时复用上次尝试的快照）
  const existingIdsMap = attempt?.excludeIdsMap ?? new Map<string, Set<string>>()
  if (!attempt) {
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
  }

  // 重试甄别：importSY 导入整包为原子操作，任一标题探测命中即判定导入已发生
  let needImport = true
  if (attempt) {
    if (attempt.phase === 'uploaded') {
      needImport = false
    } else {
      options?.onProgress?.('[传送门] 正在甄别上次批量导入结果...')
      const probeTitles = [...existingIdsMap.keys()]
      const probes = await Promise.allSettled(probeTitles.map((title) =>
        pollImportedDocNode(
          cleanUrl,
          config.apiToken,
          config.targetNotebookId,
          title,
          new Set(existingIdsMap.get(title) || []),
          options?.recoverTimeoutMs ?? 3000,
          options?.pollIntervalMs ?? 200,
        ),
      ))
      if (probes.some((p) => p.status === 'fulfilled')) {
        attempt.phase = 'uploaded'
        needImport = false
      } else {
        // 上传结果未知且全部未命中：视为导入未发生，清空旧记录全新重传
        importAttempts.delete(attemptKey)
        attempt = undefined
      }
    }
  }

  if (needImport) {
    // 1. 在当前实例触发批量导出
    const exportRes = await fetchSyncPost('/api/export/exportSYs', { ids: docIds })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`批量导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2-3. 下载批量导出包并上传至目标实例（支持 Mixed Content 代理、CORS 降级与幂等尝试记录）
    attempt = await downloadAndUploadSY({
      attemptKey,
      existingAttempt: attempt,
      excludeIdsMap: existingIdsMap,
      zipUrl: exportRes.data.zip,
      filename: `batch_docs_${Date.now()}.sy.zip`,
      cleanUrl,
      config,
      importToPath: targetInfo.importToPath,
      downloadErrorLabel: '下载批量导出包失败',
      options,
    })
  }

  // 4. 定位目标端真正新生成的所有文档 ID；若目标非根节点则批量移动，若有 onAfterImport 则传入后置钩子
  const locatedDocIds: string[] = []
  const needMove = Boolean(targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId)
  if (needMove || options?.onAfterImport) {
    const targetDocIdsToMove: string[] = []
    const pollFailures: string[] = []
    const validTitles = docTitles.filter(Boolean)
    let locatedCount = 0

    for (const title of validTitles) {
      // 每轮定位使用快照的独立副本：本轮发现的 ID 只在本轮甄别中排除（同名文档去重），
      // 不得回写共享快照，否则失败重试会把已导入文档误判为存量
      const excludeIds = new Set(existingIdsMap.get(title) || [])
      try {
        const node = await pollImportedDocNode(
          cleanUrl,
          config.apiToken,
          config.targetNotebookId,
          title,
          excludeIds,
          options?.pollTimeoutMs ?? 4000,
          options?.pollIntervalMs ?? 200,
        )
        locatedCount += 1
        locatedDocIds.push(node.id)
        // 已处于目标路径下的（重试前已移动成功）不再重复移动
        if (needMove && (targetInfo.hpath === '/' || !node.hpath.startsWith(`${targetInfo.hpath}/`))) {
          targetDocIdsToMove.push(node.id)
        }
        // 记录已找到的 ID，防止批量中有同名文档时重复匹配
        excludeIds.add(node.id)
      } catch (e) {
        pollFailures.push(title)
        console.warn(`批量传送解析目标文档 [${title}] 失败:`, e)
      }
      options?.onProgress?.(`[传送门] 正在定位目标文档 (${locatedCount}/${validTitles.length})...`)
    }

    if (needMove && targetDocIdsToMove.length > 0) {
      await moveDocsByID(cleanUrl, config.apiToken, targetDocIdsToMove, targetInfo.targetID)
    }

    if (needMove && pollFailures.length > 0) {
      const failedDesc = pollFailures.map((t) => `《${t}》`).join('、')
      if (pollFailures.length === validTitles.length) {
        // 全部定位失败：文档滞留在目标笔记本根目录，保留记录交由重试重新定位
        throw new Error(`批量传送的文档全部定位失败（${failedDesc}），文档可能仍位于目标笔记本根目录，请稍后重试`)
      }
      // 部分定位失败：如实告知，不静默吞掉
      const warning = `[传送门] 部分文档未能移动至目标路径：${failedDesc}，已保留在目标笔记本根目录`
      options?.onProgress?.(warning)
      console.warn(`批量传送部分文档未移动至目标路径: ${pollFailures.join('、')}`)
    }
  }

  // 4.5. 执行导入后置钩子（例如属性视图覆盖、备份与重绑）
  if (options?.onAfterImport && locatedDocIds.length > 0) {
    await options.onAfterImport(locatedDocIds)
  }

  const titleDesc = `共 ${docIds.length} 篇文档`
  const finalLocation = targetInfo.hpath

  // 5. 联动优化：重载目标端文件树并推送消息提示
  await notifyAndReload(cleanUrl, config, titleDesc, finalLocation)
  // 编排全部完成，清除尝试记录
  importAttempts.delete(attemptKey)
  return finalLocation
}

/**
 * 兼容门面：保持重构前 `TransportService.xxx` 的静态调用方式不变。
 * 原实现为单一巨型静态类，现已按「传输层 / 探测 / 目标文件树 / 编排」拆分为独立模块；
 * 新代码建议直接使用上方导出的模块函数。
 */
export class TransportService {
  public static readonly escapeSqlLiteral = escapeSqlLiteral
  public static readonly resetImportAttempts = resetImportAttempts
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
}
