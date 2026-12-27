/**
 * 属性视图（数据库）同步、对比与冲突处理相关类型定义
 */

/** 单个字段（列）摘要信息 */
export interface AttributeViewFieldSummary {
  id: string
  name: string
  type: string
}

/** 单个视图摘要信息 */
export interface AttributeViewViewSummary {
  id: string
  name: string
  type: string
}

/** 属性视图（数据库）结构与统计摘要 */
export interface AttributeViewSummary {
  /** 数据库 ID */
  id: string
  /** 数据库名称 */
  name: string
  /** 字段（列）列表 */
  fields: AttributeViewFieldSummary[]
  /** 视图列表 */
  views: AttributeViewViewSummary[]
  /** 数据行（条目）总数 */
  rowCount: number
  /** 包含的关联数据库 avID 列表（去重） */
  relationAvIds: string[]
  /** 所属文档人类可读路径（展示用，可选） */
  hPath?: string
  /** 目标端引用该数据库的块数量（镜像视图计数） */
  refBlockCount?: number
}

/** 字段变更项（同名但类型不同） */
export interface AttributeViewFieldTypeChange {
  name: string
  sourceType: string
  targetType: string
}

/** 源端与目标端数据库对比差异 */
export interface AttributeViewDiff {
  /** 源端独有（新增）的字段名称列表 */
  addedFields: string[]
  /** 目标端独有（覆盖后将被移除）的字段名称列表 */
  removedFields: string[]
  /** 同名但类型不同的字段列表 */
  changedFields: AttributeViewFieldTypeChange[]
  /** 源端行数 - 目标端行数 */
  rowCountDelta: number
  /** 源端视图数 - 目标端视图数 */
  viewCountDelta: number
}

/** 冲突匹配依据 */
export type AttributeViewMatchReason = 'id' | 'name' | 'id_and_name'

/** 单个目标端候选数据库及对比信息 */
export interface AttributeViewCandidate {
  target: AttributeViewSummary
  matchReason: AttributeViewMatchReason
  diff: AttributeViewDiff
}

/** 单个源端数据库的冲突描述 */
export interface AttributeViewConflict {
  sourceAvId: string
  source: AttributeViewSummary
  /** 目标端命中的候选列表（优先 ID 相同排在首位） */
  candidates: AttributeViewCandidate[]
  /** 是否为被当前文档直接引用的数据库（false 表示通过 relation 关联带出的数据库） */
  isDirect: boolean
  /** 所在环境是否存在加密限制（仅支持复制或取消） */
  encryptedRestricted?: boolean
}

/** 单个冲突数据库的解决策略 */
export type AttributeViewAction = 'overwrite' | 'copy'

export interface AttributeViewResolution {
  action: AttributeViewAction
  /** action 为 'overwrite' 时指定覆盖的目标数据库 avID */
  targetAvId?: string
}

/** sourceAvId -> 解决策略映射 */
export type AttributeViewResolutionMap = Record<string, AttributeViewResolution>

/** 覆盖执行结果摘要 */
export interface AttributeViewOverwriteSummary {
  /** 成功覆盖的数据库数量 */
  overwrittenCount: number
  /** 选择复制发送的数据库数量 */
  copiedCount: number
  /** 成功生成的本地备份路径列表 */
  backupPaths: string[]
  /** 覆盖失败但已保留副本的数据库错误提示列表 */
  warnings: string[]
}
