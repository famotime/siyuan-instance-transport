import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import {
  extractRootIdFromElement,
  resolveActiveDocId,
  resolveActiveDocIdDetailed,
  resolveActiveDocIdFromDom,
  resolveActiveDocIdFromDomDetailed,
} from '@/utils/activeDoc'

beforeEach(() => {
  document.body.innerHTML = ''
  window.happyDOM?.setURL('http://127.0.0.1:6806')
})

describe('extractRootIdFromElement（单节点解析）', () => {
  it('null/undefined 元素返回 undefined', () => {
    expect(extractRootIdFromElement(null)).toBeUndefined()
  })

  it('a：思源原生绑定的 element.protyle.block.rootID 优先', () => {
    const el = document.createElement('div')
    ;(el as any).protyle = { block: { rootID: 'id-protyle-obj' } }
    expect(extractRootIdFromElement(el)).toBe('id-protyle-obj')
  })

  it('a2：protyle.options.blockId 兜底', () => {
    const el = document.createElement('div')
    ;(el as any).protyle = { options: { blockId: 'id-options' } }
    expect(extractRootIdFromElement(el)).toBe('id-options')
  })

  it('b：文档标题节点 data-node-id（标题块 ID 恒等于 rootID）', () => {
    const el = document.createElement('div')
    el.innerHTML = '<div class="protyle-title" data-node-id="id-title"></div>'
    expect(extractRootIdFromElement(el)).toBe('id-title')
  })

  it('c：背景图节点 data-node-id', () => {
    const el = document.createElement('div')
    el.innerHTML = '<div class="protyle-background" data-node-id="id-bg"></div>'
    expect(extractRootIdFromElement(el)).toBe('id-bg')
  })

  it('d：protyle-content 的 data-doc-id / data-node-id', () => {
    const withDocId = document.createElement('div')
    withDocId.innerHTML = '<div class="protyle-content" data-doc-id="id-content-doc"></div>'
    expect(extractRootIdFromElement(withDocId)).toBe('id-content-doc')

    const withNodeId = document.createElement('div')
    withNodeId.innerHTML = '<div class="protyle-content" data-node-id="id-content-node"></div>'
    expect(extractRootIdFromElement(withNodeId)).toBe('id-content-node')
  })

  it('e：内部任意 data-doc-id 节点兜底', () => {
    const el = document.createElement('div')
    el.innerHTML = '<span data-doc-id="id-any"></span>'
    expect(extractRootIdFromElement(el)).toBe('id-any')
  })

  it('无任何可提取信息时返回 undefined', () => {
    const el = document.createElement('div')
    el.innerHTML = '<p>没有标记的普通内容</p>'
    expect(extractRootIdFromElement(el)).toBeUndefined()
  })
})

describe('resolveActiveDocIdFromDom（DOM 多重策略）', () => {
  it('优先命中激活窗口中未隐藏的 protyle（候选选择器 1）', () => {
    document.body.innerHTML = `
      <div id="layouts">
        <div class="layout__wnd--active">
          <div class="protyle" id="p-active"></div>
        </div>
        <div class="layout__wnd--active">
          <div class="protyle fn__none" id="p-hidden">
            <div class="protyle-title" data-node-id="id-hidden"></div>
          </div>
        </div>
      </div>
    `
    ;(document.querySelector('#p-active') as any).protyle = { block: { rootID: 'id-active' } }

    expect(resolveActiveDocIdFromDom()).toBe('id-active')
  })

  it('无提取信息的 protyle 不阻断后续候选继续查找', () => {
    document.body.innerHTML = `
      <div class="protyle" id="p-empty"></div>
      <div class="protyle fn__none" id="p-hidden">
        <div class="protyle-title" data-node-id="id-hidden"></div>
      </div>
    `
    // 第一批候选（含 :not(.fn__none)）命中 p-empty 但无 ID；后续 '.protyle' 全局候选兜底到 p-hidden
    expect(resolveActiveDocIdFromDom()).toBe('id-hidden')
  })

  it('面包屑节点 data-node-id 兜底（候选选择器 3）', () => {
    document.body.innerHTML = `
      <div class="protyle-breadcrumb__bar">
        <span class="protyle-breadcrumb__item" data-node-id="id-crumb"></span>
      </div>
    `
    expect(resolveActiveDocIdFromDom()).toBe('id-crumb')
  })

  it('全局 data-doc-id 节点兜底（候选选择器 4）', () => {
    document.body.innerHTML = '<div data-doc-id="id-global"></div>'
    expect(resolveActiveDocIdFromDom()).toBe('id-global')
  })

  it('空 DOM 返回 undefined', () => {
    expect(resolveActiveDocIdFromDom()).toBeUndefined()
  })
})

describe('resolveActiveDocId（组合入口）', () => {
  it('命令上下文的 protyle.rootID 优先于 DOM 探测', () => {
    document.body.innerHTML = '<div data-doc-id="id-from-dom"></div>'
    const context = { protyle: { block: { rootID: 'id-from-context' } } } as any

    expect(resolveActiveDocId(context)).toBe('id-from-context')
  })

  it('上下文缺失 protyle 时回退到 DOM 探测', () => {
    document.body.innerHTML = '<div data-doc-id="id-from-dom"></div>'
    expect(resolveActiveDocId(undefined)).toBe('id-from-dom')
    expect(resolveActiveDocId({} as any)).toBe('id-from-dom')
    expect(resolveActiveDocId({ protyle: {} } as any)).toBe('id-from-dom')
  })
})

describe('resolveActiveDocIdDetailed（置信来源标注，SM-18）', () => {
  it('命令上下文解析为高置信度', () => {
    const context = { protyle: { block: { rootID: 'id-context' } } } as any
    expect(resolveActiveDocIdDetailed(context)).toEqual({
      docId: 'id-context',
      fromFallback: false,
    })
  })

  it('激活窗口范围选择器命中为高置信度', () => {
    document.body.innerHTML = `
      <div class="layout__wnd--active">
        <div class="protyle" id="p1">
          <div class="protyle-title" data-node-id="id-focused"></div>
        </div>
      </div>
    `
    expect(resolveActiveDocIdDetailed()).toEqual({
      docId: 'id-focused',
      fromFallback: false,
    })
  })

  it('全局未隐藏 protyle 兜底命中标注 fromFallback', () => {
    document.body.innerHTML = `
      <div class="protyle" id="p-global">
        <span data-doc-id="id-global-fallback"></span>
      </div>
    `
    expect(resolveActiveDocIdDetailed()).toEqual({
      docId: 'id-global-fallback',
      fromFallback: true,
    })
  })

  it('面包屑兜底命中标注 fromFallback', () => {
    document.body.innerHTML = `
      <div class="protyle-breadcrumb__bar">
        <span class="protyle-breadcrumb__item" data-node-id="id-crumb"></span>
      </div>
    `
    expect(resolveActiveDocIdDetailed()).toEqual({
      docId: 'id-crumb',
      fromFallback: true,
    })
  })

  it('全局 data-doc-id 兜底命中标注 fromFallback', () => {
    document.body.innerHTML = '<div data-doc-id="id-global"></div>'
    expect(resolveActiveDocIdDetailed()).toEqual({
      docId: 'id-global',
      fromFallback: true,
    })
  })

  it('空 DOM 返回 undefined', () => {
    expect(resolveActiveDocIdDetailed()).toBeUndefined()
    expect(resolveActiveDocIdFromDomDetailed()).toBeUndefined()
  })

  it('高置信度选择器优先于兜底选择器', () => {
    document.body.innerHTML = `
      <div data-doc-id="id-global"></div>
      <div class="layout__wnd--active">
        <div class="protyle">
          <div class="protyle-title" data-node-id="id-focused"></div>
        </div>
      </div>
    `
    const resolution = resolveActiveDocIdDetailed()
    expect(resolution).toEqual({
      docId: 'id-focused',
      fromFallback: false,
    })
  })
})
