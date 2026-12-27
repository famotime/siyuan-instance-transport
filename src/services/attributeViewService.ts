/**
 * 属性视图（数据库）检测、对比、备份与覆盖服务
 *
 * 与思源内核机制对齐（参考 kernel/model/export.go 与 kernel/model/import.go）：
 * - exportSY/exportSYs 会自动将文档引用的 AV 及 relation 关联 AV 打包进 storage/av/<avID>.json；
 * - importSY 会无条件为每个导入的 AV 生成新 avID（等价于「复制数据库发送」）；
 * - 「覆盖」策略复用 importSY 的块 ID 与附件重映射结果：在导入完成后读取临时 newAvID.json，
 *   先为目标端原有 targetAvID.json 创建本地备份，再将临时 JSON 改写 id 为 targetAvID 覆盖写入，
 *   更新新导入文档中的 av 块与 custom-avs 引用，刷新内核缓存并清理未使用的临时副本。
 */
import type {
  AttributeViewCandidate,
  AttributeViewConflict,
  AttributeViewDiff,
  AttributeViewMatchReason,
  AttributeViewOverwriteSummary,
  AttributeViewResolutionMap,
  AttributeViewSummary,
} from '@/types/attributeView'
import type { TargetInstanceConfig } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'
import {
  cleanBaseUrl,
  createHeaders,
  getFileFromTarget,
  postToTarget,
  putFileToTarget,
} from '@/services/targetClient'
import { escapeSqlLiteral } from '@/utils/sql'

/** 思源属性视图存储目录（相对工作空间） */
const AV_STORAGE_DIR = '/data/storage/av'
/** 覆盖前的目标数据库本地备份目录（位于插件专属存储目录，避免被内核清理） */
export const AV_BACKUP_DIR = '/data/storage/petal/siyuan-instance-transport/av-backups'

/** 思源块 ID / AV ID 基本格式（例如 20240101120000-abcdefg） */
const AV_ID_PATTERN = /^\d{14}-[a-z0-9]{7}$/i

/** 布局类型中文展示映射 */
export const AV_LAYOUT_LABELS: Record<string, string> = {
  table: '表格',
  kanban: '看板',
  gallery: '画廊',
  list: '列表',
  calendar: '日历',
}

/** 字段类型中文展示映射 */
export const AV_FIELD_TYPE_LABELS: Record<string, string> = {
  block: '主键',
  text: '文本',
  number: '数字',
  date: '日期',
  select: '单选',
  mSelect: '多选',
  url: 'URL',
  email: 'Email',
  phone: '电话',
  location: '位置',
  mAsset: '资源',
  template: '模板',
  created: '创建时间',
  updated: '更新时间',
  checkbox: '复选框',
  relation: '关联',
  rollup: '汇总',
  lineNumber: '行号',
}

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
 * 校验字符串是否为合法思源节点/数据库 ID
 */
export function isValidAvId(id: string): boolean {
  return AV_ID_PATTERN.test((id || '').trim())
}

/**
 * 格式化备份文件时间戳（YYYYMMDD-HHmmss）
 */
export function formatBackupTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * 从思源 SQL / Kramdown 块属性 `custom-avs` 中解析 avID 列表
 */
export function extractAvIdsFromCustomAvs(raw: string | undefined | null): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => isValidAvId(s))
}

/**
 * 从 Kramdown 文本中提取所有 `data-av-id` 属性值
 */
export function extractAvIdsFromKramdown(kramdown: string | undefined | null): string[] {
  if (!kramdown) return []
  const ids: string[] = []
  const re = /data-av-id="([^"]+)"/g
  let match: RegExpExecArray | null = re.exec(kramdown)
  while (match !== null) {
    const id = match[1].trim()
    if (isValidAvId(id) && !ids.includes(id)) {
      ids.push(id)
    }
    match = re.exec(kramdown)
  }
  return ids
}

/**
 * 替换 Kramdown 文本中的 `data-av-id`（精确替换指定旧 ID 为新 ID）
 */
export function replaceAvIdInKramdown(kramdown: string, oldAvId: string, newAvId: string): string {
  if (!kramdown || !oldAvId || !newAvId || oldAvId === newAvId) {
    return kramdown
  }
  const escaped = oldAvId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return kramdown.replace(new RegExp(`data-av-id="${escaped}"`, 'g'), `data-av-id="${newAvId}"`)
}

/**
 * 解析原始 AV JSON 并生成结构摘要（纯函数）
 */
export function summarizeAttributeView(rawJson: string | Record<string, any>, hPath?: string): AttributeViewSummary {
  const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson
  const keyValues: any[] = Array.isArray(data?.keyValues) ? data.keyValues : []
  const viewsRaw: any[] = Array.isArray(data?.views) ? data.views : []

  const fields = keyValues
    .filter((kv) => kv?.key && typeof kv.key === 'object')
    .map((kv) => ({
      id: String(kv.key.id || ''),
      name: String(kv.key.name || ''),
      type: String(kv.key.type || ''),
    }))

  const relationAvIds: string[] = []
  for (const kv of keyValues) {
    if (kv?.key?.type === 'relation' && typeof kv.key.relation?.avID === 'string') {
      const relId = kv.key.relation.avID.trim()
      if (isValidAvId(relId) && !relationAvIds.includes(relId)) {
        relationAvIds.push(relId)
      }
    }
  }

  // 行数优先取主键列 values.length，否则取所有列的最大长度
  const blockKv = keyValues.find((kv) => kv?.key?.type === 'block')
  let rowCount = 0
  if (blockKv && Array.isArray(blockKv.values)) {
    rowCount = blockKv.values.length
  } else {
    for (const kv of keyValues) {
      if (Array.isArray(kv?.values) && kv.values.length > rowCount) {
        rowCount = kv.values.length
      }
    }
  }

  const views = viewsRaw.map((v) => ({
    id: String(v?.id || ''),
    name: String(v?.name || ''),
    type: String(v?.type || ''),
  }))

  return {
    id: String(data?.id || ''),
    name: String(data?.name || ''),
    fields,
    views,
    rowCount,
    relationAvIds,
    ...(hPath ? { hPath } : {}),
  }
}

/**
 * 对比源端与目标端两个数据库摘要，返回字段/行数/视图差异（纯函数）
 */
export function diffAttributeViews(
  source: AttributeViewSummary,
  target: AttributeViewSummary,
): AttributeViewDiff {
  const sourceFieldMap = new Map<string, string>()
  for (const f of source.fields) {
    const key = f.name.trim()
    if (key) sourceFieldMap.set(key, f.type)
  }

  const targetFieldMap = new Map<string, string>()
  for (const f of target.fields) {
    const key = f.name.trim()
    if (key) targetFieldMap.set(key, f.type)
  }

  const addedFields: string[] = []
  const removedFields: string[] = []
  const changedFields: Array<{ name: string, sourceType: string, targetType: string }> = []

  for (const [name, sType] of sourceFieldMap.entries()) {
    if (!targetFieldMap.has(name)) {
      addedFields.push(name)
    } else {
      const tType = targetFieldMap.get(name)!
      if (sType !== tType) {
        changedFields.push({
          name,
          sourceType: sType,
          targetType: tType,
        })
      }
    }
  }

  for (const name of targetFieldMap.keys()) {
    if (!sourceFieldMap.has(name)) {
      removedFields.push(name)
    }
  }

  return {
    addedFields,
    removedFields,
    changedFields,
    rowCountDelta: source.rowCount - target.rowCount,
    viewCountDelta: source.views.length - target.views.length,
  }
}

/**
 * 按「ID 相同」或「非空名称相同」规则匹配目标端候选数据库（纯函数）
 * 返回顺序：ID 与名称均相同 > 仅 ID 相同 > 仅名称相同
 */
export function matchAttributeViewCandidates(
  source: AttributeViewSummary,
  targets: AttributeViewSummary[],
): AttributeViewCandidate[] {
  const sourceName = source.name.trim()
  const candidates: AttributeViewCandidate[] = []

  for (const target of targets) {
    const idMatched = !!source.id && source.id === target.id
    const nameMatched = !!sourceName && sourceName === target.name.trim()

    if (!idMatched && !nameMatched) continue

    let matchReason: AttributeViewMatchReason
    if (idMatched && nameMatched) {
      matchReason = 'id_and_name'
    } else if (idMatched) {
      matchReason = 'id'
    } else {
      matchReason = 'name'
    }

    candidates.push({
      target,
      matchReason,
      diff: diffAttributeViews(source, target),
    })
  }

  const priority: Record<AttributeViewMatchReason, number> = {
    id_and_name: 0,
    id: 1,
    name: 2,
  }
  candidates.sort((a, b) => priority[a.matchReason] - priority[b.matchReason])
  return candidates
}

/**
 * 改写 AV JSON 顶层 id 字段（保持其他内容原样，保留内核已完成重映射的块 ID 与附件引用）
 */
export function rewriteAvJsonId(rawJson: string, newId: string): string {
  const parsed = JSON.parse(rawJson)
  parsed.id = newId
  return JSON.stringify(parsed)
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
    try {
      const maybeErr = JSON.parse(text)
      if (maybeErr && typeof maybeErr === 'object' && typeof maybeErr.code === 'number' && maybeErr.code < 0 && 'msg' in maybeErr && !('spec' in maybeErr) && !('keyValues' in maybeErr)) {
        return {
          ok: false,
          text: '',
          encrypted: maybeErr.code === -3,
        }
      }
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
 * 在 importSY 完成后执行数据库覆盖策略：
 * 1. 通过源端与目标端新导入文档中数据库块的一一对应（或名称匹配），解析 sourceAvId -> tempNewAvId；
 * 2. 对每个选择 overwrite 的数据库：
 *    a. 读取刚导入的临时 tempNewAvId.json（内核已完成块 ID 与附件重映射）；
 *    b. 备份目标端原有 targetAvID.json 到本地备份目录（备份失败则中止该库覆盖并保留副本）；
 *    c. 改写临时 JSON 的顶层 id 为 targetAvID，putFile 覆盖写入目标数据库；
 *    d. 更新新导入文档内的 av 块 kramdown 与 custom-avs 指向 targetAvID；
 *    e. 调用 reloadAttributeView 刷新目标端缓存；
 *    f. 调用 removeUnusedAttributeView 清理未使用的临时副本 tempNewAvId.json。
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
  const resolveTempAvId = (sourceAvId: string): string | undefined => {
    const source = collected.summaryMap.get(sourceAvId)
    if (!source) return undefined
    const sourceName = source.name.trim()
    const sourceFieldNames = source.fields.map((f) => f.name.trim()).sort().join('|')

    // 优先匹配名称与字段名集合完全一致且尚未分配的临时库
    for (const [tempId, info] of tempAvDataMap.entries()) {
      if (usedTempAvIds.has(tempId)) continue
      const tempFieldNames = info.summary.fields.map((f) => f.name.trim()).sort().join('|')
      if (info.summary.name.trim() === sourceName && tempFieldNames === sourceFieldNames) {
        usedTempAvIds.add(tempId)
        return tempId
      }
    }

    // 其次匹配名称与行数一致的临时库
    for (const [tempId, info] of tempAvDataMap.entries()) {
      if (usedTempAvIds.has(tempId)) continue
      if (info.summary.name.trim() === sourceName && info.summary.rowCount === source.rowCount) {
        usedTempAvIds.add(tempId)
        return tempId
      }
    }

    // 最后按名称匹配
    if (sourceName) {
      for (const [tempId, info] of tempAvDataMap.entries()) {
        if (usedTempAvIds.has(tempId)) continue
        if (info.summary.name.trim() === sourceName) {
          usedTempAvIds.add(tempId)
          return tempId
        }
      }
    }

    return undefined
  }

  for (const [sourceAvId, resolution] of overwriteEntries) {
    const targetAvId = resolution.targetAvId!
    const sourceName = collected.summaryMap.get(sourceAvId)?.name || sourceAvId
    const tempAvId = resolveTempAvId(sourceAvId)

    if (!tempAvId) {
      summary.warnings.push(`未在已导入文档中定位到《${sourceName}》的临时副本，已保留导入结果`)
      continue
    }

    const tempInfo = tempAvDataMap.get(tempAvId)
    if (!tempInfo) {
      summary.warnings.push(`未能读取《${sourceName}》的临时数据库文件，已保留导入副本`)
      continue
    }

    // 1. 先为目标端原有数据库创建本地备份（备份失败则中止该库覆盖，确保安全）
    const backupRes = await backupTargetAvJson(cleanUrl, config.apiToken, targetAvId)
    if (!backupRes.ok) {
      summary.warnings.push(`《${sourceName}》覆盖前备份失败（${backupRes.errorMsg}），已中止覆盖并保留新导入副本`)
      continue
    }
    if (backupRes.backupPath) {
      summary.backupPaths.push(backupRes.backupPath)
    }

    // 2. 改写临时 JSON 顶层 id 为 targetAvId 并覆盖写入目标数据库
    let rewrittenJson: string
    try {
      rewrittenJson = rewriteAvJsonId(tempInfo.raw, targetAvId)
    } catch (e: any) {
      summary.warnings.push(`《${sourceName}》序列化失败（${e?.message || e}），已保留导入副本`)
      continue
    }

    const putRes = await putFileToTarget(
      cleanUrl,
      config.apiToken,
      `${AV_STORAGE_DIR}/${targetAvId}.json`,
      rewrittenJson,
      `${targetAvId}.json`,
      30000,
    )
    if (!putRes.ok) {
      summary.warnings.push(`《${sourceName}》覆盖写入失败（${putRes.errorMsg}），已保留备份与导入副本`)
      continue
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
    await rebindCustomAvsInDocs(cleanUrl, config.apiToken, importedDocIds, tempAvId, targetAvId)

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

  return summary
}
