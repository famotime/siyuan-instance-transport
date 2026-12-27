import type {
  DiscoveredInstance,
  TargetInstanceConfig,
  TargetNotebook,
} from '@/types/transport'

import {
  flushPromises,
  mount,
} from '@vue/test-utils'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import SettingDialog from '@/components/SettingDialog.vue'
import { setPlugin } from '@/main'
import { TransportService } from '@/services/transportService'

// SettingDialog 依赖 `siyuan` 宿主模块与插件单例（@/main）
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(async () => ({
    code: 0,
    data: null,
    msg: '',
  })),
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

const staleTokenError = new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')

/** 与组件内的自动保存防抖间隔保持一致 */
const AUTO_SAVE_DEBOUNCE_MS = 300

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
  return {
    id,
    name,
    closed: false,
  }
}

async function mountAndClickTest() {
  const wrapper = mount(SettingDialog, {
    props: { initialConfig: makeConfig() },
  })
  const testBtn = wrapper.findAll('button').find((btn) => btn.text().includes('测试连接并刷新列表'))
  expect(testBtn, '应存在测试连接按钮').toBeTruthy()
  await testBtn!.trigger('click')
  await flushPromises()
  // 推进防抖计时器，落盘挂起的自动保存
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  document.body.innerHTML = ''
  // 提供插件单例，供组件 onMounted 绑定 onConfigUpdated
  setPlugin({ onConfigUpdated: undefined } as any)
  // 仅替换 setTimeout/clearTimeout（防抖断言需要），保留 setImmediate 供 flushPromises 使用
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('settingDialog 笔记本同步逻辑（RF-005 + SM-14）', () => {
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

  it('连接成功但选中笔记本不在列表中：保留原选择并提示重新选择（不静默改写）', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([nb('nb9', '另一个库')])
    const wrapper = await mountAndClickTest()

    expect((wrapper.vm as any).form.targetNotebookId).toBe('nb1')
    expect((wrapper.vm as any).form.targetNotebookName).toBe('旧名称')
    expect(wrapper.find('.status-bar').text()).toContain('未找到原选中的笔记本')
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
    const testBtn = wrapper.findAll('button').find((btn) => btn.text().includes('测试连接并刷新列表'))
    await testBtn!.trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)

    // 第一次调用携带旧 Token，重试调用不带 Token
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy.mock.calls[0][1]).toBe('stale-token')
    expect(spy.mock.calls[1][1]).toBe('')

    expect((wrapper.vm as any).form.apiToken).toBe('')
    expect(wrapper.find('.status-bar').text()).toContain('已自动清除不匹配的 API Token')
    expect((wrapper.vm as any).form.targetNotebookName).toBe('清 Token 后的库')
  })

  it('残留旧 Token 触发 401 且清 Token 重试成功但无笔记本：提示告警而非连接失败', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks')
      .mockRejectedValueOnce(staleTokenError)
      .mockResolvedValueOnce([])

    const wrapper = mount(SettingDialog, {
      props: { initialConfig: makeConfig({ apiToken: 'stale-token' }) },
    })
    const testBtn = wrapper.findAll('button').find((btn) => btn.text().includes('测试连接并刷新列表'))
    await testBtn!.trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)

    expect(wrapper.find('.status-bar').text()).toContain('没有打开的笔记本')
    // 不得回退为携带旧 Token 的原始错误文案（连接实际已成功）
    expect(wrapper.find('.status-bar').text()).not.toContain('✗ 连接失败')
    expect((wrapper.vm as any).form.apiToken).toBe('')
    // 无笔记本时不改动原选中项
    expect((wrapper.vm as any).form.targetNotebookId).toBe('nb1')
  })

  it('普通连接失败：展示错误消息且保留 Token', async () => {
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockRejectedValue(new Error('无法连接至目标实例'))
    const wrapper = mount(SettingDialog, {
      props: { initialConfig: makeConfig({ apiToken: 'keep-token' }) },
    })
    const testBtn = wrapper.findAll('button').find((btn) => btn.text().includes('测试连接并刷新列表'))
    await testBtn!.trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)

    expect(wrapper.find('.status-bar').text()).toContain('✗ 连接失败: 无法连接至目标实例')
    expect((wrapper.vm as any).form.apiToken).toBe('keep-token')
  })
})

describe('settingDialog 自动保存治理（SM-13）', () => {
  it('表单变更在防抖期内不立即保存，推进计时器后才落盘', async () => {
    const wrapper = mount(SettingDialog, { props: { initialConfig: makeConfig() } })
    await flushPromises()

    ;(wrapper.vm as any).form.targetName = '防抖改名'
    await flushPromises()
    expect(wrapper.emitted('change')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)
    await flushPromises()
    const changes = wrapper.emitted('change')
    expect(changes?.length).toBe(1)
    expect((changes!.at(-1)![0] as TargetInstanceConfig).targetName).toBe('防抖改名')
  })

  it('连续多次表单变更合并为一次防抖保存', async () => {
    const wrapper = mount(SettingDialog, { props: { initialConfig: makeConfig() } })
    await flushPromises()

    ;(wrapper.vm as any).form.targetName = '改名一'
    await flushPromises()
    ;(wrapper.vm as any).form.targetName = '改名二'
    await flushPromises()
    ;(wrapper.vm as any).form.targetName = '改名三'
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)
    await flushPromises()

    const changes = wrapper.emitted('change')
    expect(changes?.length).toBe(1)
    expect((changes!.at(-1)![0] as TargetInstanceConfig).targetName).toBe('改名三')
  })

  it('弹窗卸载时立即落盘挂起的防抖保存（flush on unmount）', async () => {
    // 卸载后 wrapper.emitted() 不可靠，改用 onChange 监听断言
    const changeSpy = vi.fn()
    const wrapper = mount(SettingDialog, {
      props: {
        initialConfig: makeConfig(),
        onChange: changeSpy,
      },
    })
    await flushPromises()

    ;(wrapper.vm as any).form.targetName = '关闭前改名'
    await flushPromises()
    expect(changeSpy).not.toHaveBeenCalled()

    wrapper.unmount()
    await flushPromises()

    expect(changeSpy).toHaveBeenCalledTimes(1)
    expect(changeSpy.mock.calls[0][0].targetName).toBe('关闭前改名')
  })
})

describe('settingDialog 探测生命周期（SM-12）', () => {
  it('弹窗卸载后探测续体不再改写表单或触发保存', async () => {
    let resolveDiscovery: (list: any[]) => void = () => {}
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances').mockImplementation(
      () => new Promise((resolve) => {
        resolveDiscovery = resolve
      }),
    )
    const wrapper = mount(SettingDialog, {
      props: {
        initialConfig: makeConfig({
          autoDetect: true,
          targetUrl: '',
        }),
      },
    })
    await flushPromises()

    const refreshBtn = wrapper.findAll('button').find((btn) => btn.text().includes('重新探测'))
    expect(refreshBtn, '应存在重新探测按钮').toBeTruthy()
    await refreshBtn!.trigger('click')
    await flushPromises()

    // 探测挂起期间关闭弹窗
    wrapper.unmount()
    resolveDiscovery([{
      url: 'http://127.0.0.1:6807',
      needToken: false,
      isLocal: true,
    }])
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)
    await flushPromises()

    expect((wrapper.vm as any).form.targetUrl).toBe('')
    expect(wrapper.emitted('change')).toBeUndefined()
    discoverSpy.mockRestore()
  })

  it('探测发现实例时仅在尚未选定目标地址的情况下自动选定', async () => {
    // onFound 实时回调与探测完成均不应覆盖已配置的 targetUrl（其在发现列表中）
    const discoverSpy = vi.spyOn(TransportService, 'autoDiscoverInstances').mockImplementation(
      async (_signal, onFound) => {
        const items: DiscoveredInstance[] = [
          {
            url: 'http://127.0.0.1:6807',
            needToken: false,
            isLocal: true,
          },
          {
            url: 'http://127.0.0.1:6806',
            needToken: false,
            isLocal: true,
          },
        ]
        items.forEach((item) => onFound?.(item))
        return items
      },
    )
    vi.spyOn(TransportService, 'fetchTargetNotebooks').mockResolvedValue([nb('nb1', '笔记一')])
    const wrapper = mount(SettingDialog, {
      props: {
        initialConfig: makeConfig({
          autoDetect: true,
          targetUrl: 'http://127.0.0.1:6806',
        }),
      },
    })
    await flushPromises()

    const refreshBtn = wrapper.findAll('button').find((btn) => btn.text().includes('重新探测'))
    await refreshBtn!.trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS)

    // 已配置的 targetUrl 在发现列表中 → 保持不覆盖
    expect((wrapper.vm as any).form.targetUrl).toBe('http://127.0.0.1:6806')
    discoverSpy.mockRestore()
  })
})

describe('settingDialog 说明文字改为 tooltip 与移除自动保存提示', () => {
  it('不再渲染 .b3-label__text 与底部自动保存提示，6 个表单项均渲染 tooltip 触发图标', async () => {
    const wrapper = mount(SettingDialog, { props: { initialConfig: makeConfig() } })
    await flushPromises()

    expect(wrapper.findAll('.b3-label__text')).toHaveLength(0)
    expect(wrapper.find('.auto-save-tip').exists()).toBe(false)
    expect(wrapper.findAll('.info-tooltip-trigger')).toHaveLength(6)
  })

  it('悬停/离开 tooltip 触发图标时通过 Teleport 在 body 渲染和销毁说明浮层', async () => {
    const wrapper = mount(SettingDialog, { props: { initialConfig: makeConfig() } })
    await flushPromises()

    const triggers = wrapper.findAll('.info-tooltip-trigger')
    expect(triggers[0].attributes('aria-label')).toBe('自定义目标实例显示名称')

    await triggers[0].trigger('mouseenter')
    await flushPromises()
    let popup = document.body.querySelector('.info-tooltip-popup')
    expect(popup).not.toBeNull()
    expect(popup!.textContent?.trim()).toBe('自定义目标实例显示名称')

    await triggers[0].trigger('mouseleave')
    await flushPromises()
    popup = document.body.querySelector('.info-tooltip-popup')
    expect(popup).toBeNull()
  })

  it('目标实例地址 tooltip 文案随 autoDetect 状态切换', async () => {
    const wrapper = mount(SettingDialog, { props: { initialConfig: makeConfig({ autoDetect: false }) } })
    await flushPromises()

    const urlTrigger = wrapper.findAll('.info-tooltip-trigger')[1]
    expect(urlTrigger.attributes('aria-label')).toBe('目标思源实例监听的 HTTP 地址')

    ;(wrapper.vm as any).form.autoDetect = true
    await flushPromises()
    expect(urlTrigger.attributes('aria-label')).toBe('已开启自动探测，可从发现的实例中选择发送目标')
  })
})
