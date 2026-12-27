import type { AttributeViewConflict } from '@/types/attributeView'
import { mount } from '@vue/test-utils'
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import AttributeViewConflictDialog from '@/components/AttributeViewConflictDialog.vue'

function makeConflict(overrides: Partial<AttributeViewConflict> = {}): AttributeViewConflict {
  return {
    sourceAvId: '20240101120000-src0001',
    source: {
      id: '20240101120000-src0001',
      name: '阅读清单',
      fields: [
        {
          id: 'k1',
          name: '书名',
          type: 'block',
        },
        {
          id: 'k2',
          name: '评分',
          type: 'number',
        },
      ],
      views: [{
        id: 'v1',
        name: '表格',
        type: 'table',
      }],
      rowCount: 5,
      relationAvIds: [],
    },
    candidates: [
      {
        target: {
          id: '20240102120000-tgt0002',
          name: '阅读清单',
          fields: [{
            id: 'k1',
            name: '书名',
            type: 'block',
          }],
          views: [{
            id: 'v1',
            name: '表格',
            type: 'table',
          }],
          rowCount: 2,
          relationAvIds: [],
          hPath: '/阅读',
          refBlockCount: 2,
        },
        matchReason: 'name',
        diff: {
          addedFields: ['评分'],
          removedFields: [],
          changedFields: [],
          rowCountDelta: 3,
          viewCountDelta: 0,
        },
      },
    ],
    isDirect: true,
    ...overrides,
  }
}

describe('attributeViewConflictDialog', () => {
  it('renders comparison info and emits overwrite/copy/cancel for single conflict', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    const wrapper = mount(AttributeViewConflictDialog, {
      props: {
        conflicts: [makeConflict()],
        onConfirm,
        onCancel,
      },
    })

    expect(wrapper.text()).toContain('阅读清单')
    expect(wrapper.text()).toContain('名称相同')
    expect(wrapper.text()).toContain('+ 新增字段：评分')
    expect(wrapper.text()).toContain('源端多 3 行')
    expect(wrapper.text()).toContain('2 处视图引用该数据库')

    const buttons = wrapper.findAll('button')
    await buttons.find((b) => b.text() === '覆盖并发送')!.trigger('click')
    expect(onConfirm).toHaveBeenCalledWith({
      '20240101120000-src0001': {
        action: 'overwrite',
        targetAvId: '20240102120000-tgt0002',
      },
    })

    await buttons.find((b) => b.text() === '复制数据库发送')!.trigger('click')
    expect(onConfirm).toHaveBeenLastCalledWith({
      '20240101120000-src0001': {
        action: 'copy',
        targetAvId: '20240102120000-tgt0002',
      },
    })

    await buttons.find((b) => b.text() === '取消发送')!.trigger('click')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('disables overwrite when encryptedRestricted is true', () => {
    const wrapper = mount(AttributeViewConflictDialog, {
      props: {
        conflicts: [makeConflict({ encryptedRestricted: true })],
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      },
    })

    const overwriteBtn = wrapper.findAll('button').find((b) => b.text() === '覆盖并发送')!
    expect(overwriteBtn.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('加密笔记本限制')
  })

  it('supports batch overwrite all for multiple conflicts', async () => {
    const onConfirm = vi.fn()
    const c1 = makeConflict({ sourceAvId: '20240101120000-src0001' })
    const c2 = makeConflict({
      sourceAvId: '20240101120000-src0009',
      isDirect: false,
      source: {
        ...c1.source,
        id: '20240101120000-src0009',
        name: '作者库',
      },
      candidates: [
        {
          ...c1.candidates[0],
          target: {
            ...c1.candidates[0].target,
            id: '20240102120000-tgt0009',
            name: '作者库',
          },
        },
      ],
    })

    const wrapper = mount(AttributeViewConflictDialog, {
      props: {
        conflicts: [c1, c2],
        onConfirm,
        onCancel: vi.fn(),
      },
    })

    expect(wrapper.text()).toContain('关联数据库')
    await wrapper.findAll('button').find((b) => b.text() === '全部覆盖')!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text() === '确认发送')!.trigger('click')

    expect(onConfirm).toHaveBeenCalledWith({
      '20240101120000-src0001': {
        action: 'overwrite',
        targetAvId: '20240102120000-tgt0002',
      },
      '20240101120000-src0009': {
        action: 'overwrite',
        targetAvId: '20240102120000-tgt0009',
      },
    })
  })

  it('switches active candidate and formats matchReason, views, field type changes, and row deltas', async () => {
    const conflict = makeConflict({
      candidates: [
        {
          target: {
            id: '20240102120000-tgt0002',
            name: '阅读清单',
            fields: [{
              id: 'k2',
              name: '评分',
              type: 'text',
            }],
            views: [{
              id: 'v1',
              name: '表格',
              type: 'table',
            }],
            rowCount: 8,
            relationAvIds: [],
            hPath: '/阅读A',
          },
          matchReason: 'id_and_name',
          diff: {
            addedFields: [],
            removedFields: ['旧列'],
            changedFields: [{
              name: '评分',
              sourceType: 'number',
              targetType: 'text',
            }],
            rowCountDelta: -3,
            viewCountDelta: 0,
          },
        },
        {
          target: {
            id: '20240103120000-tgt0003',
            name: '阅读清单',
            fields: [],
            views: [{
              id: 'v2',
              name: '看板',
              type: 'kanban',
            }],
            rowCount: 5,
            relationAvIds: [],
            hPath: '/阅读B',
          },
          matchReason: 'id',
          diff: {
            addedFields: [],
            removedFields: [],
            changedFields: [],
            rowCountDelta: 0,
            viewCountDelta: 0,
          },
        },
      ],
    })

    const onConfirm = vi.fn()
    const wrapper = mount(AttributeViewConflictDialog, {
      props: {
        conflicts: [conflict],
        onConfirm,
        onCancel: vi.fn(),
      },
    })

    expect(wrapper.text()).toContain('ID 与名称相同')
    expect(wrapper.text()).toContain('1 个（表格）')
    expect(wrapper.text()).toContain('源端少 3 行')
    expect(wrapper.text()).toContain('- 目标独有：旧列')
    expect(wrapper.text()).toContain('~ 类型变更：评分（文本 → 数字）')

    await wrapper.find('select').setValue('20240103120000-tgt0003')
    expect(wrapper.text()).toContain('ID 相同')
    expect(wrapper.text()).toContain('1 个（看板）')

    await wrapper.findAll('button').find((b) => b.text() === '覆盖并发送')!.trigger('click')
    expect(onConfirm).toHaveBeenCalledWith({
      '20240101120000-src0001': {
        action: 'overwrite',
        targetAvId: '20240103120000-tgt0003',
      },
    })
  })
})
