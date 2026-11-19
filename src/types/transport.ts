/**
 * 思源实例文档传输相关的类型定义
 */

export interface TargetInstanceConfig {
  /** 目标实例自定义名称，默认为 '目标实例' */
  targetName?: string
  /** 是否开启自动探测目标实例 */
  autoDetect: boolean
  /** 目标实例地址，如 http://127.0.0.1:6517 */
  targetUrl: string
  /** 目标实例 API Token（若开启鉴权） */
  apiToken: string
  /** 默认目标笔记本 ID */
  targetNotebookId: string
  /** 目标笔记本名称（展示缓存） */
  targetNotebookName?: string
  /** 目标保存路径，如 /接收目录 */
  targetPath?: string
  /** 传输后自动重载目标端文件树 */
  autoReloadTree: boolean
  /** 传输后向目标端推送通知气泡 */
  remoteNotify: boolean
  /**
   * 配置版本（保存时间戳）。用于跨设备同步仲裁：
   * onDataChanged 仅接受磁盘 revision 不低于内存的快照，防止旧同步回退新配置。
   * 缺失视为手动编辑/旧版本配置，总是接受。
   */
  revision?: number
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

/** 目标实例存储路径信息 */
export interface TargetPathInfo {
  hpath: string
  targetID: string
  importToPath: string
}

/** 探测到的思源实例信息 */
export interface DiscoveredInstance {
  url: string
  version?: string
  needToken: boolean
  isLocal: boolean
}

export const DEFAULT_CONFIG: TargetInstanceConfig = {
  targetName: '目标实例',
  autoDetect: false,
  targetUrl: 'http://127.0.0.1:6517',
  apiToken: '',
  targetNotebookId: '',
  targetNotebookName: '',
  targetPath: '/',
  autoReloadTree: true,
  remoteNotify: true,
}
