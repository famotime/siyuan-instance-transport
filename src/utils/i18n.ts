import zhCN from '@/../i18n/zh-CN.json'

type I18nDict = Record<string, unknown>
export type I18nKey = keyof typeof zhCN

let activeI18n: I18nDict | null = null

/**
 * 注入宿主加载的插件 i18n 字典（未注入或缺失键时回退到 zh-CN 默认文案）
 */
export function setI18nSource(dict: I18nDict | null | undefined): void {
  activeI18n = dict && typeof dict === 'object' ? dict : null
}

/**
 * 获取本地化文本，支持 `{name}` 占位符插值
 */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const fromHost = activeI18n?.[key]
  const raw = typeof fromHost === 'string' && fromHost.length > 0
    ? fromHost
    : zhCN[key]
  if (!params) {
    return raw
  }
  return raw.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match)
}
