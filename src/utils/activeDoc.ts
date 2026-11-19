/**
 * 活动文档 ID 解析工具
 *
 * 从快捷键/命令上下文或页面 DOM 中，按多重策略解析当前活动 Protyle 编辑器的文档 ID。
 * 自插件入口（src/index.ts）抽离，便于独立测试与复用。
 */
import type { ICommandContext } from 'siyuan'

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

/**
 * 按候选选择器优先级在 DOM 中查找最可能的活动 Protyle 编辑器文档 ID
 */
export function resolveActiveDocIdFromDom(): string | undefined {
  // 1. 按优先级在 DOM 中查找最可能的活动 Protyle 编辑器容器
  const candidateSelectors = [
    // 激活窗口中未隐藏的 protyle 编辑器
    '.layout__wnd--active .protyle:not(.fn__none)',
    // 激活 Tab 页签中的 protyle 编辑器
    '.layout__wnd--active .layout-tab-container:not(.fn__none) .protyle',
    // 当前获取焦点的 Tab 项对应的 protyle
    '.item--focus + .layout-tab-container .protyle',
    // 中心布局激活窗口中的 protyle
    '#layouts .layout__wnd--active .protyle',
    // 全局任何未隐藏的 protyle 编辑器 (常见于顶栏点击时)
    '.protyle:not(.fn__none)',
    // 全局任意 protyle 编辑器
    '.protyle',
  ]

  for (const selector of candidateSelectors) {
    const elements = document.querySelectorAll(selector)
    for (let i = 0; i < elements.length; i++) {
      const id = extractRootIdFromElement(elements[i])
      if (id) return id
    }
  }

  // 2. 尝试从顶部面包屑按钮获取 (面包屑项通常包含 data-node-id)
  const breadcrumbItem = document.querySelector('.protyle-breadcrumb__bar .protyle-breadcrumb__item[data-node-id]')
  const breadcrumbId = breadcrumbItem?.getAttribute('data-node-id')
  if (breadcrumbId) return breadcrumbId

  // 3. 尝试全局任意带 data-doc-id 的元素
  const globalDocIdNode = document.querySelector('[data-doc-id]')
  const globalDocId = globalDocIdNode?.getAttribute('data-doc-id')
  if (globalDocId) return globalDocId

  return undefined
}

/**
 * 多重策略获取当前活动的文档 ID：优先命令上下文，其次 DOM 探测
 */
export function resolveActiveDocId(context?: ICommandContext): string | undefined {
  // 1. 尝试从快捷键或菜单命令上下文获取
  if (context?.protyle?.block?.rootID) {
    return context.protyle.block.rootID
  }
  return resolveActiveDocIdFromDom()
}
