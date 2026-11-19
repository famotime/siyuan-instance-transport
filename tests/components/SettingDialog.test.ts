import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// SettingDialog 依赖 `siyuan` 宿主模块与插件单例（@/main）
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(async () => ({ code: 0, data: null, msg: '' })),
  showMessage: vi.fn(() => 123),
  getFrontend: vi.fn(() => 'desktop'),
  Plugin: class Plugin {},
  Dialog: class Dialog {
    element: HTMLElement
    constructor(options: any) {
      this.element = document.createElement('div')
      this.element.innerHTML = options?.content || ''
    }

    destroy() {}
  },
}))

import { flushPromises, mount } from '@vue/test-utils'
import SettingDialog from '@/components/SettingDialog.vue'
import { TransportService } from '@/services/transportService'
import { setPlugin } from '@/main'
import type { TargetInstanceConfig, TargetNotebook } from '@/types/transport'

const staleTokenError = new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')

function makeConfig(overrides: Partial<TargetInstanceConfig> = {}): TargetInstanceConfig {
  return {
    targetName: '测试实例',
    autoDetect: false,
    targetUrl: 'http://127.0.0.1:6806',
    apiToken: '',
    targetNotebookId: 'nb1',
    targetNotebookName: '旧名称',
    targetPath: '/',
    autoReloadTree: true,
    remoteNotify: true,
    ...overrides,
  }
}

function nb(id: string, name: string): TargetNotebook {
  return { id, name, closed: false }
}

async function mountAndClickTest() {
  const wrapper = mount(SettingDialog, {
    props: { initialConfig: makeConfig() },
  })
  const testBtn = wrapper.findAll('button').find(btn => btn.text().includes('测试连接并刷新列表'))
  expect(testBtn, '应存在测试连接按钮').toBeTruthy()
  await testBtn!.trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  document.body.innerHTML = ''
  // 提供插件单例，供组件 onMounted 绑定 onConfigUpdated
  setPlugin({ onConfigUpdated: undefined } as any)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SettingDialog 笔记本同步逻辑（RF-005）', () => {
  it('连接成功且选中笔记本在列表中：同步最新名称并自动保存', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([nb('nb1', '新名称'), nb('nb2', '其他')])
    const wrapper = await mountAndClickTest()

    expect((wrapper.vm as any).form.targetNotebookName).toBe('新名称')
    expect((wrapper.vm as any).form.targetNotebookId).toBe('nb1')
    expect(wrapper.find('.status-bar').text()).toContain('连接成功')

    const changes = wrapper.emitted('change')
    expect(changes?.length).toBeGreaterThan(0)
    const lastConfig = changes!.at(-1)![0] as TargetInstanceConfig
    expect(lastConfig.targetNotebookName).toBe('新名称')
    expect(lastConfig.targetNotebookId).toBe('nb1')
  })

  it('连接成功但选中笔记本不在列表中：默认选中第一个', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([nb('nb9', '另一个库')])
    const wrapper = await mountAndClickTest()

    expect((wrapper.vm as any).form.targetNotebookId).toBe('nb9')
    expect((wrapper.vm as any).form.targetNotebookName).toBe('另一个库')
  })

  it('目标实例无打开笔记本：提示告警且不改动选中项', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([])
    const wrapper = await mountAndClickTest()

    expect(wrapper.find('.status-bar').text()).toContain('没有打开的笔记本')
    expect((wrapper.vm as any).form.targetNotebookId).toBe('nb1')
    expect((wrapper.vm as any).form.targetNotebookName).toBe('旧名称')
  })

  it('残留旧 Token 触发 401：自动清空 Token 并重试成功', async () => {
    const spy = vi.spyOn(TransportService, 'fetchTargetNotebooks')
      .mockRejectedValueOnce(staleTokenError)
      .mockResolvedValueOnce([nb('nb1', '清 Token 后的库')])

    const wrapper = mount(SettingDialog, {
      props: { initialConfig: makeConfig({ apiToken: 'stale-token' }) },
    })
    const testBtn = wrapper.findAll('button').find(btn => btn.text().includes('测试连接并刷新列表'))
    await testBtn!.trigger('click')
    await flushPromises()

    // 第一次调用携带旧 Token，重试调用不带 Token
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy.mock.calls[0][1]).toBe('stale-token')
    expect(spy.mock.calls[1][1]).toBe('')

    expect((wrapper.vm as any).form.apiToken).toBe('')
    expect(wrapper.find('.status-bar').text()).toContain('已自动清除不匹配的 API Token')
    expect((wrapper.vm as any).form.targetNotebookName).toBe('清 Token 后的库')
  })

  it('普通连接失败：展示错误消息且保留 Token', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockRejectedValue(new Error('无法连接至目标实例'))
    const wrapper = mount(SettingDialog, {
      props: { initialConfig: makeConfig({ apiToken: 'keep-token' }) },
    })
    const testBtn = wrapper.findAll('button').find(btn => btn.text().includes('测试连接并刷新列表'))
    await testBtn!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.status-bar').text()).toContain('✗ 连接失败: 无法连接至目标实例')
    expect((wrapper.vm as any).form.apiToken).toBe('keep-token')
  })
})
