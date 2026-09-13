/**
 * 思源实例文档传输相关的类型定义
 */

export interface TargetInstanceConfig {
  /** 目标实例自定义名称，默认为 '目标实例' */
  targetName?: string
  /** 目标实例地址，如 http://127.0.0.1:6517 */
  targetUrl: string
  /** 目标实例 API Token（若开启鉴权） */
  apiToken: string
  /** 默认目标笔记本 ID */
  targetNotebookId: string
  /** 目标笔记本名称（展示缓存） */
  targetNotebookName?: string
  /** 传输后自动重载目标端文件树 */
  autoReloadTree: boolean
  /** 传输后向目标端推送通知气泡 */
  remoteNotify: boolean
}

export interface TargetNotebook {
  id: string
  name: string
  icon?: string
  closed: boolean
}

export interface TransportItem {
  id: string
  title: string
  path?: string
  notebookId?: string
}

export const DEFAULT_CONFIG: TargetInstanceConfig = {
  targetName: '目标实例',
  targetUrl: 'http://127.0.0.1:6517',
  apiToken: '',
  targetNotebookId: '',
  targetNotebookName: '',
  autoReloadTree: true,
  remoteNotify: true,
}
