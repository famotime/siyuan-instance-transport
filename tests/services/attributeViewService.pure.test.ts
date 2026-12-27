import {
  describe,
  expect,
  it,
} from 'vitest'
import {
  diffAttributeViews,
  extractAvIdsFromCustomAvs,
  extractAvIdsFromKramdown,
  isValidAvId,
  matchAttributeViewCandidates,
  matchTempAvIdForSource,
  replaceAvIdInKramdown,
  rewriteAvJsonId,
  summarizeAttributeView,
} from '@/services/attributeViewService'

const ID_1 = '20240101120000-abc1234'
const ID_2 = '20240202130000-def5678'
const ID_3 = '20240303140000-ghi9012'

describe('attributeViewService pure functions', () => {
  it('validates SiYuan AV ID format', () => {
    expect(isValidAvId(ID_1)).toBe(true)
    expect(isValidAvId('invalid-id')).toBe(false)
    expect(isValidAvId('')).toBe(false)
  })

  it('extracts avIDs from custom-avs and kramdown', () => {
    expect(extractAvIdsFromCustomAvs(`${ID_1}, ${ID_2}, bad`)).toEqual([ID_1, ID_2])
    const kd = `<div data-type="NodeAttributeView" data-av-id="${ID_1}" data-av-type="table"></div>`
    expect(extractAvIdsFromKramdown(kd)).toEqual([ID_1])
  })

  it('replaces only matching data-av-id in kramdown', () => {
    const kd = `<div data-av-id="${ID_1}"></div><div data-av-id="${ID_2}"></div>`
    expect(replaceAvIdInKramdown(kd, ID_1, ID_3)).toBe(
      `<div data-av-id="${ID_3}"></div><div data-av-id="${ID_2}"></div>`,
    )
  })

  it('summarizes AV JSON including fields, views, rowCount, and relationAvIds', () => {
    const raw = {
      spec: 1,
      id: ID_1,
      name: '项目管理',
      keyValues: [
        {
          key: {
            id: 'k1',
            name: '主键',
            type: 'block',
          },
          values: [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }],
        },
        {
          key: {
            id: 'k2',
            name: '状态',
            type: 'select',
          },
          values: [{ id: 'v4' }],
        },
        {
          key: {
            id: 'k3',
            name: '关联任务',
            type: 'relation',
            relation: { avID: ID_2 },
          },
          values: [],
        },
      ],
      views: [
        {
          id: 'vw1',
          name: '表格视图',
          type: 'table',
        },
        {
          id: 'vw2',
          name: '看板',
          type: 'kanban',
        },
      ],
    }

    const summary = summarizeAttributeView(JSON.stringify(raw), '/工作/项目')
    expect(summary.id).toBe(ID_1)
    expect(summary.name).toBe('项目管理')
    expect(summary.fields).toHaveLength(3)
    expect(summary.rowCount).toBe(3)
    expect(summary.views).toHaveLength(2)
    expect(summary.relationAvIds).toEqual([ID_2])
    expect(summary.hPath).toBe('/工作/项目')
  })

  it('diffs source and target AV summaries accurately', () => {
    const source = summarizeAttributeView({
      id: ID_1,
      name: '任务库',
      keyValues: [
        {
          key: {
            id: 'k1',
            name: '名称',
            type: 'block',
          },
          values: [{}, {}, {}],
        },
        {
          key: {
            id: 'k2',
            name: '优先级',
            type: 'number',
          },
          values: [],
        },
        {
          key: {
            id: 'k3',
            name: '负责人',
            type: 'text',
          },
          values: [],
        },
      ],
      views: [{
        id: 'v1',
        name: '表格',
        type: 'table',
      }],
    })
    const target = summarizeAttributeView({
      id: ID_2,
      name: '任务库',
      keyValues: [
        {
          key: {
            id: 'k1',
            name: '名称',
            type: 'block',
          },
          values: [{}],
        },
        {
          key: {
            id: 'k2',
            name: '优先级',
            type: 'select',
          },
          values: [],
        },
        {
          key: {
            id: 'k4',
            name: '旧备注',
            type: 'text',
          },
          values: [],
        },
      ],
      views: [
        {
          id: 'v1',
          name: '表格',
          type: 'table',
        },
        {
          id: 'v2',
          name: '看板',
          type: 'kanban',
        },
      ],
    })

    const diff = diffAttributeViews(source, target)
    expect(diff.addedFields).toEqual(['负责人'])
    expect(diff.removedFields).toEqual(['旧备注'])
    expect(diff.changedFields).toEqual([
      {
        name: '优先级',
        sourceType: 'number',
        targetType: 'select',
      },
    ])
    expect(diff.rowCountDelta).toBe(2)
    expect(diff.viewCountDelta).toBe(-1)
  })

  it('matches candidates by id_and_name > id > name and ignores empty-name non-id matches', () => {
    const source = summarizeAttributeView({
      id: ID_1,
      name: '同名库',
      keyValues: [],
      views: [],
    })
    const targets = [
      summarizeAttributeView({
        id: ID_2,
        name: '同名库',
        keyValues: [],
        views: [],
      }),
      summarizeAttributeView({
        id: ID_1,
        name: '旧名称',
        keyValues: [],
        views: [],
      }),
      summarizeAttributeView({
        id: ID_3,
        name: '其他库',
        keyValues: [],
        views: [],
      }),
    ]

    const matches = matchAttributeViewCandidates(source, targets)
    expect(matches.map((m) => `${m.target.id}:${m.matchReason}`)).toEqual([
      `${ID_1}:id`,
      `${ID_2}:name`,
    ])

    const emptyNameSource = summarizeAttributeView({
      id: ID_1,
      name: '',
      keyValues: [],
      views: [],
    })
    const emptyNameTarget = summarizeAttributeView({
      id: ID_2,
      name: '',
      keyValues: [],
      views: [],
    })
    expect(matchAttributeViewCandidates(emptyNameSource, [emptyNameTarget])).toEqual([])
  })

  it('rewrites top-level id without altering other fields', () => {
    const raw = JSON.stringify({
      spec: 1,
      id: ID_1,
      name: '保留名称',
      keyValues: [],
    })
    const rewritten = JSON.parse(rewriteAvJsonId(raw, ID_2))
    expect(rewritten.id).toBe(ID_2)
    expect(rewritten.name).toBe('保留名称')
    expect(rewritten.spec).toBe(1)
  })

  it('matches temp AV IDs by name+fields > name+rowCount > name and skips already used IDs', () => {
    const source = summarizeAttributeView({
      id: ID_1,
      name: '清单',
      keyValues: [
        {
          key: {
            id: 'k1',
            name: '名称',
            type: 'block',
          },
          values: [{}, {}],
        },
        {
          key: {
            id: 'k2',
            name: '状态',
            type: 'select',
          },
          values: [],
        },
      ],
      views: [],
    })

    const byNameAndFields = summarizeAttributeView({
      id: ID_2,
      name: '清单',
      keyValues: [
        {
          key: {
            id: 'k2',
            name: '状态',
            type: 'select',
          },
          values: [],
        },
        {
          key: {
            id: 'k1',
            name: '名称',
            type: 'block',
          },
          values: [{}],
        },
      ],
      views: [],
    })

    const byNameAndRows = summarizeAttributeView({
      id: ID_3,
      name: '清单',
      keyValues: [
        {
          key: {
            id: 'k1',
            name: '标题',
            type: 'block',
          },
          values: [{}, {}],
        },
      ],
      views: [],
    })

    const tempMap = new Map([
      [ID_3, {
        raw: '{}',
        summary: byNameAndRows,
      }],
      [ID_2, {
        raw: '{}',
        summary: byNameAndFields,
      }],
    ])
    const used = new Set<string>()

    expect(matchTempAvIdForSource(source, tempMap, used)).toBe(ID_2)
    expect(matchTempAvIdForSource(source, tempMap, used)).toBe(ID_3)
    expect(matchTempAvIdForSource(source, tempMap, used)).toBeUndefined()
    expect(matchTempAvIdForSource(undefined, tempMap, used)).toBeUndefined()
  })
})
