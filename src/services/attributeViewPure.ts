/**
 * 属性视图（数据库）纯函数与展示映射模块
 *
 * 零 I/O、零 `siyuan` 宿主依赖，便于独立单测与跨模块复用。
 */
import type {
  AttributeViewCandidate,
  AttributeViewDiff,
  AttributeViewMatchReason,
  AttributeViewSummary,
} from '@/types/attributeView'

/** 思源属性视图存储目录（相对工作空间） */
export const AV_STORAGE_DIR = '/data/storage/av'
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
 * 在导入后生成的临时数据库集合中，为指定源数据库匹配对应的临时副本 ID（纯函数）
 *
 * 匹配优先级：名称 + 字段名集合完全一致 > 名称 + 行数一致 > 仅名称一致（跳过已分配项）。
 */
export function matchTempAvIdForSource(
  source: AttributeViewSummary | undefined,
  tempAvDataMap: Map<string, { raw: string, summary: AttributeViewSummary }>,
  usedTempAvIds: Set<string>,
): string | undefined {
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
