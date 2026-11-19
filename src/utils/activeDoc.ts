/**
 * 活动文档 ID 解析工具
 *
 * 从快捷键/命令上下文或页面 DOM 中，按多重策略解析当前活动 Protyle 编辑器的文档 ID。
 * 自插件入口（src/index.ts）抽离，便于独立测试与复用。
 */
import type { ICommandContext } from 'siyuan'

/** 活动文档解析结果（含置信来源标注） */
export interface ActiveDocResolution {
  docId: string
  /**
   * 是否通过低优先级全局兜底解析（全局 protyle 选择器 / 面包屑 / 全局 data-doc-id）。
   * 为 true 时焦点不明确，可能解析到非当前窗口的文档，调用方应先向用户确认
   */
  fromFallback: boolean
}

/**
 * 从单个 protyle HTML 节点中解析 rootID
 */
export function extractRootIdFromElement(el: Element | null): string | undefined {
  if (!el) return undefined

  // A. 思源原生将 Protyle 实例绑定在 element.protyle 上
  const protyleObj = (el as any).protyle
  if (protyleObj?.block?.rootID) {
    return protyleObj.block.rootID
  }
  if (protyleObj?.options?.blockId) {
    return protyleObj.options.blockId
  }

  // B. 尝试从文档标题节点的 data-node-id 获取（标题块的 data-node-id 永远等于 rootID）
  const titleNode = el.querySelector('.protyle-title[data-node-id]')
  const titleId = titleNode?.getAttribute('data-node-id')
  if (titleId) return titleId

  // C. 尝试从背景图节点的 data-node-id 获取
  const bgNode = el.querySelector('.protyle-background[data-node-id]')
  const bgId = bgNode?.getAttribute('data-node-id')
  if (bgId) return bgId

  // D. 尝试从 protyle-content 的 data-doc-id 或 data-node-id 获取
  const contentNode = el.querySelector('.protyle-content[data-doc-id]') || el.querySelector('.protyle-content[data-node-id]')
  const contentDocId = contentNode?.getAttribute('data-doc-id') || contentNode?.getAttribute('data-node-id')
  if (contentDocId) return contentDocId

  // E. 尝试在内部任意包含 data-doc-id 的节点获取
  const anyDocIdNode = el.querySelector('[data-doc-id]')
  const anyDocId = anyDocIdNode?.getAttribute('data-doc-id')
  if (anyDocId) return anyDocId

  return undefined
}

/** 按选择器查找首个可解析出 rootID 的元素 */
function extractFirstRootId(selector: string): string | undefined {
  const elements = document.querySelectorAll(selector)
  for (let i = 0; i < elements.length; i++) {
    const id = extractRootIdFromElement(elements[i])
    if (id) return id
  }
  return undefined
}

/** 高置信度选择器：范围限定在激活窗口 / 焦点 Tab 内 */
const FOCUSED_SELECTORS = [
  // 激活窗口中未隐藏的 protyle 编辑器
  '.layout__wnd--active .protyle:not(.fn__none)',
  // 激活 Tab 页签中的 protyle 编辑器
  '.layout__wnd--active .layout-tab-container:not(.fn__none) .protyle',
  // 当前获取焦点的 Tab 项对应的 protyle
  '.item--focus + .layout-tab-container .protyle',
  // 中心布局激活窗口中的 protyle
  '#layouts .layout__wnd--active .protyle',
]

/**
 * 按候选选择器优先级在 DOM 中查找活动文档，并标注置信来源
 */
export function resolveActiveDocIdFromDomDetailed(): ActiveDocResolution | undefined {
  // 1. 高置信度：激活窗口/焦点 Tab 范围内的 protyle
  for (const selector of FOCUSED_SELECTORS) {
    const id = extractFirstRootId(selector)
    if (id) {
      return {
        docId: id,
        fromFallback: false,
      }
    }
  }

  // 2. 低优先级兜底（焦点不明确，可能是非当前窗口的文档，调用方应确认）：
  //    全局未隐藏 protyle → 全局任意 protyle → 面包屑 → 全局 data-doc-id
  const fallbackId =
    extractFirstRootId('.protyle:not(.fn__none)')
    ?? extractFirstRootId('.protyle')
    ?? document.querySelector('.protyle-breadcrumb__bar .protyle-breadcrumb__item[data-node-id]')?.getAttribute('data-node-id')
    ?? document.querySelector('[data-doc-id]')?.getAttribute('data-doc-id')
    ?? undefined
  if (fallbackId) {
    return {
      docId: fallbackId,
      fromFallback: true,
    }
  }

  return undefined
}

/**
 * 按候选选择器优先级在 DOM 中查找最可能的活动 Protyle 编辑器文档 ID
 */
export function resolveActiveDocIdFromDom(): string | undefined {
  return resolveActiveDocIdFromDomDetailed()?.docId
}

/**
 * 多重策略获取当前活动的文档 ID（含置信来源标注）：
 * 命令上下文与激活窗口范围选择器为高置信度；全局兜底命中标注 fromFallback
 */
export function resolveActiveDocIdDetailed(context?: ICommandContext): ActiveDocResolution | undefined {
  // 1. 尝试从快捷键或菜单命令上下文获取（高置信度）
  if (context?.protyle?.block?.rootID) {
    return {
      docId: context.protyle.block.rootID,
      fromFallback: false,
    }
  }
  return resolveActiveDocIdFromDomDetailed()
}

/**
 * 多重策略获取当前活动的文档 ID：优先命令上下文，其次 DOM 探测
 */
export function resolveActiveDocId(context?: ICommandContext): string | undefined {
  return resolveActiveDocIdDetailed(context)?.docId
}
