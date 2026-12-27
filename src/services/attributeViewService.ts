/**
 * 属性视图（数据库）检测、对比、备份与覆盖服务
 *
 * 与思源内核机制对齐（参考 kernel/model/export.go 与 kernel/model/import.go）：
 * - exportSY/exportSYs 会自动将文档引用的 AV 及 relation 关联 AV 打包进 storage/av/<avID>.json；
 * - importSY 会无条件为每个导入的 AV 生成新 avID（等价于「复制数据库发送」）；
 * - 「覆盖」策略复用 importSY 的块 ID 与附件重映射结果：在导入完成后读取临时 newAvID.json，
 *   先为目标端原有 targetAvID.json 创建本地备份，再将临时 JSON 改写 id 为 targetAvID 覆盖写入，
 *   更新新导入文档中的 av 块与 custom-avs 引用，刷新内核缓存并清理未使用的临时副本。
 *
 * 零 I/O 纯函数与标签映射见 `@/services/attributeViewPure`。
 */
import type {
  AttributeViewConflict,
  AttributeViewOverwriteSummary,
  AttributeViewResolutionMap,
  AttributeViewSummary,
} from '@/types/attributeView'
import type { TargetInstanceConfig } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'
import {
  AV_BACKUP_DIR,
  AV_STORAGE_DIR,
  extractAvIdsFromCustomAvs,
  extractAvIdsFromKramdown,
  formatBackupTimestamp,
  isValidAvId,
  matchAttributeViewCandidates,
  matchTempAvIdForSource,
  replaceAvIdInKramdown,
  rewriteAvJsonId,
  summarizeAttributeView,
} from '@/services/attributeViewPure'
import {
  cleanBaseUrl,
  createHeaders,
  getFileFromTarget,
  parseGetFileBusinessError,
  postToTarget,
  putFileToTarget,
} from '@/services/targetClient'
import { escapeSqlLiteral } from '@/utils/sql'

export {
  AV_BACKUP_DIR,
  AV_FIELD_TYPE_LABELS,
  AV_LAYOUT_LABELS,
  diffAttributeViews,
  extractAvIdsFromCustomAvs,
  extractAvIdsFromKramdown,
  formatBackupTimestamp,
  isValidAvId,
  matchAttributeViewCandidates,
  matchTempAvIdForSource,
  replaceAvIdInKramdown,
  rewriteAvJsonId,
  summarizeAttributeView,
} from '@/services/attributeViewPure'

/** 源端文档数据库收集结果 */
export interface CollectedAttributeViews {
  /** 文档直接引用的 avID 集合 */
  directAvIds: string[]
  /** 含递归 relation 关联在内的全部 avID 集合（去重，直接引用排在前面） */
  allAvIds: string[]
  /** avID -> 源端读取到的原始 JSON 字符串 */
  rawJsonMap: Map<string, string>
  /** avID -> 源端数据库摘要 */
  summaryMap: Map<string, AttributeViewSummary>
  /** 是否检测到加密限制 */
  encryptedRestricted: boolean
}

/** 文档内单个数据库块绑定记录 */
export interface TargetAvBlockBinding {
  blockId: string
  avId: string
  kramdown: string
}

/**
 * 在当前（源）实例读取指定 AV JSON 原文
 */
async function fetchSourceAvJson(avId: string): Promise<{ ok: boolean, text: string, encrypted?: boolean }> {
  try {
    const res = await fetch('/api/file/getFile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: `${AV_STORAGE_DIR}/${avId}.json` }),
    })
    const text = await res.text()
    if (!res.ok) {
      return {
        ok: false,
        text: '',
      }
    }
    const bizErr = parseGetFileBusinessError(text)
    if (bizErr) {
      return {
        ok: false,
        text: '',
        encrypted: bizErr.code === -3,
      }
    }
    try {
      JSON.parse(text)
    } catch {
      return {
        ok: false,
        text: '',
      }
    }
    return {
      ok: true,
      text,
    }
  } catch {
    return {
      ok: false,
      text: '',
    }
  }
}

/**
 * 扫描源端文档列表所引用的全部数据库（包含 relation 关联数据库递归收集）
 */
export async function collectDocAttributeViewIds(docIds: string[]): Promise<CollectedAttributeViews> {
  const result: CollectedAttributeViews = {
    directAvIds: [],
    allAvIds: [],
    rawJsonMap: new Map(),
    summaryMap: new Map(),
    encryptedRestricted: false,
  }

  if (!docIds.length) return result

  const rootIdList = docIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  const directSet = new Set<string>()

  // 1. 查询文档内所有数据库视图块（type='av'）
  try {
    const avBlocksRes = await fetchSyncPost('/api/query/sql', {
      stmt: `SELECT id, markdown FROM blocks WHERE root_id IN (${rootIdList}) AND type = 'av'`,
    })
    if (avBlocksRes?.code === 0 && Array.isArray(avBlocksRes.data)) {
      for (const row of avBlocksRes.data) {
        if (!row?.id) continue
        try {
          const kdRes = await fetchSyncPost('/api/block/getBlockKramdown', { id: row.id })
          if (kdRes?.code === 0 && typeof kdRes.data?.kramdown === 'string') {
            for (const avId of extractAvIdsFromKramdown(kdRes.data.kramdown)) {
              directSet.add(avId)
            }
          }
        } catch {
          // 单块读取失败时继续尝试其余块
        }
      }
    }
  } catch (e) {
    console.warn('[传送门] 查询文档内数据库视图块异常:', e)
  }

  // 2. 查询文档内包含 custom-avs 属性的绑定块
  try {
    const attrBlocksRes = await fetchSyncPost('/api/query/sql', {
      stmt: `SELECT value FROM attributes WHERE root_id IN (${rootIdList}) AND name = 'custom-avs'`,
    })
    if (attrBlocksRes?.code === 0 && Array.isArray(attrBlocksRes.data)) {
      for (const row of attrBlocksRes.data) {
        for (const avId of extractAvIdsFromCustomAvs(row?.value)) {
          directSet.add(avId)
        }
      }
    }
  } catch (e) {
    console.warn('[传送门] 查询文档内 custom-avs 属性异常:', e)
  }

  result.directAvIds = [...directSet]
  if (!result.directAvIds.length) return result

  // 3. 递归读取源端 AV JSON，并收集关联数据库（relation）
  const visited = new Set<string>()
  const queue = [...result.directAvIds]
  while (queue.length > 0) {
    const avId = queue.shift()!
    if (visited.has(avId) || !isValidAvId(avId)) continue
    visited.add(avId)
    result.allAvIds.push(avId)

    const fetched = await fetchSourceAvJson(avId)
    if (fetched.encrypted) {
      result.encryptedRestricted = true
      continue
    }
    if (!fetched.ok || !fetched.text) continue

    try {
      const summary = summarizeAttributeView(fetched.text)
      result.rawJsonMap.set(avId, fetched.text)
      result.summaryMap.set(avId, summary)
      for (const relAvId of summary.relationAvIds) {
        if (!visited.has(relAvId)) {
          queue.push(relAvId)
        }
      }
    } catch (e) {
      console.warn(`[传送门] 解析源端数据库 ${avId} 失败:`, e)
    }
  }

  return result
}

/**
 * 探测目标实例已存在的数据库，并返回与源端冲突的数据库列表
 */
export async function detectAttributeViewConflicts(
  collected: CollectedAttributeViews,
  config: TargetInstanceConfig,
): Promise<AttributeViewConflict[]> {
  if (!collected.allAvIds.length) return []

  const cleanUrl = cleanBaseUrl(config.targetUrl)
  if (!cleanUrl) return []

  const headers = createHeaders(config.apiToken)
  const searchRes = await postToTarget(
    cleanUrl,
    '/api/av/searchAttributeView',
    { keyword: '' },
    headers,
    10000,
  )

  if (!searchRes.ok || searchRes.data?.code !== 0) {
    const msg = searchRes.data?.msg || (searchRes.status === 0 ? '无法连接至目标实例' : `HTTP ${searchRes.status}`)
    throw new Error(`检测目标端数据库失败: ${msg}`)
  }

  const results: any[] = Array.isArray(searchRes.data?.data?.results)
    ? searchRes.data.data.results
    : []

  // 聚合目标端数据库元信息（avID -> hPath / 引用块数 / name）
  const targetMetaMap = new Map<string, { name: string, hPath?: string, refBlockIds: Set<string> }>()
  for (const item of results) {
    const avId = String(item?.avID || '').trim()
    if (!isValidAvId(avId)) continue
    let meta = targetMetaMap.get(avId)
    if (!meta) {
      meta = {
        name: String(item?.avName || ''),
        hPath: typeof item?.hPath === 'string' ? item.hPath : undefined,
        refBlockIds: new Set(),
      }
      targetMetaMap.set(avId, meta)
    }
    if (item?.blockID) {
      meta.refBlockIds.add(String(item.blockID))
    }
    if (!meta.hPath && typeof item?.hPath === 'string') {
      meta.hPath = item.hPath
    }
  }

  // 筛出可能与源端冲突的目标 avID（同 ID 或同名），按需读取其完整 JSON 用于结构对比
  const candidateTargetIds = new Set<string>()
  for (const sourceAvId of collected.allAvIds) {
    const source = collected.summaryMap.get(sourceAvId)
    if (!source) continue
    const sourceName = source.name.trim()
    for (const [targetAvId, meta] of targetMetaMap.entries()) {
      if (targetAvId === sourceAvId || (sourceName && sourceName === meta.name.trim())) {
        candidateTargetIds.add(targetAvId)
      }
    }
  }

  if (!candidateTargetIds.size) return []

  const targetSummaries: AttributeViewSummary[] = []
  let targetEncrypted = false
  for (const targetAvId of candidateTargetIds) {
    const meta = targetMetaMap.get(targetAvId)!
    const fileRes = await getFileFromTarget(cleanUrl, config.apiToken, `${AV_STORAGE_DIR}/${targetAvId}.json`, 10000)
    if (fileRes.ok && fileRes.text) {
      try {
        const summary = summarizeAttributeView(fileRes.text, meta.hPath)
        summary.refBlockCount = meta.refBlockIds.size
        targetSummaries.push(summary)
        continue
      } catch {
        // 解析失败时回退为元信息摘要
      }
    } else if (fileRes.errorMsg && fileRes.errorMsg.includes('加密')) {
      targetEncrypted = true
    }

    targetSummaries.push({
      id: targetAvId,
      name: meta.name,
      fields: [],
      views: [],
      rowCount: 0,
      relationAvIds: [],
      hPath: meta.hPath,
      refBlockCount: meta.refBlockIds.size,
    })
  }

  const directSet = new Set(collected.directAvIds)
  const conflicts: AttributeViewConflict[] = []
  for (const sourceAvId of collected.allAvIds) {
    const source = collected.summaryMap.get(sourceAvId)
    if (!source) continue
    const candidates = matchAttributeViewCandidates(source, targetSummaries)
    if (candidates.length > 0) {
      conflicts.push({
        sourceAvId,
        source,
        candidates,
        isDirect: directSet.has(sourceAvId),
        encryptedRestricted: collected.encryptedRestricted || targetEncrypted || undefined,
      })
    }
  }

  return conflicts
}

/**
 * 查询目标端指定文档集合内所有的数据库视图块绑定（blockId -> avId）
 */
export async function queryTargetAvBindingsInDocs(
  baseUrl: string,
  token: string | undefined,
  docIds: string[],
): Promise<TargetAvBlockBinding[]> {
  if (!docIds.length) return []
  const headers = createHeaders(token)
  const rootIdList = docIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  const bindings: TargetAvBlockBinding[] = []

  try {
    const sqlRes = await postToTarget(
      baseUrl,
      '/api/query/sql',
      { stmt: `SELECT id FROM blocks WHERE root_id IN (${rootIdList}) AND type = 'av'` },
      headers,
      10000,
    )
    if (!sqlRes.ok || sqlRes.data?.code !== 0 || !Array.isArray(sqlRes.data?.data)) {
      return bindings
    }

    for (const row of sqlRes.data.data) {
      if (!row?.id) continue
      const kdRes = await postToTarget(
        baseUrl,
        '/api/block/getBlockKramdown',
        { id: row.id },
        headers,
        8000,
      )
      const kramdown = kdRes.ok && kdRes.data?.code === 0 && typeof kdRes.data?.data?.kramdown === 'string'
        ? kdRes.data.data.kramdown
        : ''
      for (const avId of extractAvIdsFromKramdown(kramdown)) {
        bindings.push({
          blockId: String(row.id),
          avId,
          kramdown,
        })
      }
    }
  } catch (e) {
    console.warn('[传送门] 查询目标端导入文档数据库绑定异常:', e)
  }

  return bindings
}

/**
 * 备份目标端原有数据库 JSON 至目标实例的本地插件备份目录
 * （独立于 storage/av/，不会被思源内核未使用数据库清理误删）
 */
async function backupTargetAvJson(
  cleanUrl: string,
  token: string | undefined,
  targetAvId: string,
): Promise<{ ok: boolean, backupPath?: string, errorMsg?: string }> {
  const existing = await getFileFromTarget(cleanUrl, token, `${AV_STORAGE_DIR}/${targetAvId}.json`, 15000)
  if (!existing.ok || !existing.text) {
    return {
      ok: false,
      errorMsg: existing.errorMsg || `读取目标数据库 ${targetAvId} 原文失败`,
    }
  }

  const backupFileName = `${targetAvId}_${formatBackupTimestamp()}.json`
  const backupPath = `${AV_BACKUP_DIR}/${backupFileName}`
  const putRes = await putFileToTarget(cleanUrl, token, backupPath, existing.text, backupFileName, 30000)
  if (!putRes.ok) {
    return {
      ok: false,
      errorMsg: putRes.errorMsg || `写入本地备份失败 (${backupPath})`,
    }
  }

  return {
    ok: true,
    backupPath,
  }
}

/**
 * 将新导入文档中的 custom-avs 属性从 tempAvId 替换为 targetAvId
 */
async function rebindCustomAvsInDocs(
  cleanUrl: string,
  token: string | undefined,
  docIds: string[],
  tempAvId: string,
  targetAvId: string,
): Promise<void> {
  if (!docIds.length) return
  const headers = createHeaders(token)
  const rootIdList = docIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  const res = await postToTarget(
    cleanUrl,
    '/api/query/sql',
    {
      stmt: `SELECT block_id, value FROM attributes WHERE root_id IN (${rootIdList}) AND name = 'custom-avs'`,
    },
    headers,
    10000,
  )
  if (!res.ok || res.data?.code !== 0 || !Array.isArray(res.data?.data)) {
    return
  }

  for (const row of res.data.data) {
    const blockId = String(row?.block_id || '')
    const rawVal = String(row?.value || '')
    if (!blockId || !rawVal.includes(tempAvId)) continue
    const ids = extractAvIdsFromCustomAvs(rawVal).map((id) => (id === tempAvId ? targetAvId : id))
    const deduped = [...new Set(ids)].join(',')
    await postToTarget(
      cleanUrl,
      '/api/attr/setBlockAttrs',
      {
        id: blockId,
        attrs: { 'custom-avs': deduped },
      },
      headers,
      8000,
    )
  }
}

/**
 * 执行单个数据库的覆盖流程：备份 → 改写 ID 覆盖写入 → 重绑 av 块与 custom-avs → 刷新缓存 → 清理临时副本
 */
async function overwriteSingleAttributeView(params: {
  cleanUrl: string
  token: string | undefined
  headers: Record<string, string>
  importedDocIds: string[]
  targetBindings: TargetAvBlockBinding[]
  sourceName: string
  tempAvId: string
  tempRawJson: string
  targetAvId: string
  summary: AttributeViewOverwriteSummary
}): Promise<void> {
  const {
    cleanUrl,
    token,
    headers,
    importedDocIds,
    targetBindings,
    sourceName,
    tempAvId,
    tempRawJson,
    targetAvId,
    summary,
  } = params

  // 1. 先为目标端原有数据库创建本地备份（备份失败则中止该库覆盖，确保安全）
  const backupRes = await backupTargetAvJson(cleanUrl, token, targetAvId)
  if (!backupRes.ok) {
    summary.warnings.push(`《${sourceName}》覆盖前备份失败（${backupRes.errorMsg}），已中止覆盖并保留新导入副本`)
    return
  }
  if (backupRes.backupPath) {
    summary.backupPaths.push(backupRes.backupPath)
  }

  // 2. 改写临时 JSON 顶层 id 为 targetAvId 并覆盖写入目标数据库
  let rewrittenJson: string
  try {
    rewrittenJson = rewriteAvJsonId(tempRawJson, targetAvId)
  } catch (e: any) {
    summary.warnings.push(`《${sourceName}》序列化失败（${e?.message || e}），已保留导入副本`)
    return
  }

  const putRes = await putFileToTarget(
    cleanUrl,
    token,
    `${AV_STORAGE_DIR}/${targetAvId}.json`,
    rewrittenJson,
    `${targetAvId}.json`,
    30000,
  )
  if (!putRes.ok) {
    summary.warnings.push(`《${sourceName}》覆盖写入失败（${putRes.errorMsg}），已保留备份与导入副本`)
    return
  }

  // 3. 将新导入文档中的数据库块（type='av'）重新指向 targetAvId
  const blocksToUpdate = targetBindings.filter((b) => b.avId === tempAvId)
  for (const binding of blocksToUpdate) {
    const updatedKramdown = replaceAvIdInKramdown(binding.kramdown, tempAvId, targetAvId)
    if (updatedKramdown !== binding.kramdown) {
      const updateRes = await postToTarget(
        cleanUrl,
        '/api/block/updateBlock',
        {
          dataType: 'markdown',
          data: updatedKramdown,
          id: binding.blockId,
        },
        headers,
        10000,
      )
      if (!updateRes.ok || updateRes.data?.code !== 0) {
        summary.warnings.push(`《${sourceName}》文档引用更新失败（块 ${binding.blockId}），请检查目标文档`)
      }
    }
  }

  // 4. 更新新导入文档中的 custom-avs 属性
  await rebindCustomAvsInDocs(cleanUrl, token, importedDocIds, tempAvId, targetAvId)

  // 5. 刷新目标端数据库缓存与视图
  await postToTarget(
    cleanUrl,
    '/api/ui/reloadAttributeView',
    { id: targetAvId },
    headers,
    8000,
  ).catch(() => {})

  // 6. 清理不再被引用的临时副本数据库文件
  await postToTarget(
    cleanUrl,
    '/api/av/removeUnusedAttributeView',
    { id: tempAvId },
    headers,
    8000,
  ).catch(() => {})

  summary.overwrittenCount += 1
}

/**
 * 在 importSY 完成后执行数据库覆盖策略：
 * 1. 通过源端与目标端新导入文档中数据库块的一一对应（或名称匹配），解析 sourceAvId -> tempNewAvId；
 * 2. 对每个选择 overwrite 的数据库执行 `overwriteSingleAttributeView`。
 */
export async function applyAttributeViewOverwrites(
  importedDocIds: string[],
  collected: CollectedAttributeViews,
  resolutions: AttributeViewResolutionMap,
  config: TargetInstanceConfig,
): Promise<AttributeViewOverwriteSummary> {
  const summary: AttributeViewOverwriteSummary = {
    overwrittenCount: 0,
    copiedCount: 0,
    backupPaths: [],
    warnings: [],
  }

  const overwriteEntries = Object.entries(resolutions).filter(([, r]) => r.action === 'overwrite' && r.targetAvId)
  summary.copiedCount = Object.values(resolutions).filter((r) => r.action === 'copy').length

  if (!overwriteEntries.length || !importedDocIds.length) {
    return summary
  }

  const cleanUrl = cleanBaseUrl(config.targetUrl)
  const headers = createHeaders(config.apiToken)

  // 查询刚导入文档内所有的 av 块与内核新分配的 tempNewAvId
  const targetBindings = await queryTargetAvBindingsInDocs(cleanUrl, config.apiToken, importedDocIds)
  const tempAvIds = [...new Set(targetBindings.map((b) => b.avId))]

  // 读取临时 AV JSON 以便与 sourceAvId 建立精准映射（优先按名称+字段特征唯一匹配）
  const tempAvDataMap = new Map<string, { raw: string, summary: AttributeViewSummary }>()
  for (const tempAvId of tempAvIds) {
    const fileRes = await getFileFromTarget(cleanUrl, config.apiToken, `${AV_STORAGE_DIR}/${tempAvId}.json`, 15000)
    if (fileRes.ok && fileRes.text) {
      try {
        tempAvDataMap.set(tempAvId, {
          raw: fileRes.text,
          summary: summarizeAttributeView(fileRes.text),
        })
      } catch {
        // 忽略损坏项
      }
    }
  }

  const usedTempAvIds = new Set<string>()
  for (const [sourceAvId, resolution] of overwriteEntries) {
    const targetAvId = resolution.targetAvId!
    const source = collected.summaryMap.get(sourceAvId)
    const sourceName = source?.name || sourceAvId
    const tempAvId = matchTempAvIdForSource(source, tempAvDataMap, usedTempAvIds)

    if (!tempAvId) {
      summary.warnings.push(`未在已导入文档中定位到《${sourceName}》的临时副本，已保留导入结果`)
      continue
    }

    const tempInfo = tempAvDataMap.get(tempAvId)
    if (!tempInfo) {
      summary.warnings.push(`未能读取《${sourceName}》的临时数据库文件，已保留导入副本`)
      continue
    }

    await overwriteSingleAttributeView({
      cleanUrl,
      token: config.apiToken,
      headers,
      importedDocIds,
      targetBindings,
      sourceName,
      tempAvId,
      tempRawJson: tempInfo.raw,
      targetAvId,
      summary,
    })
  }

  return summary
}
