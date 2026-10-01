import type { ICommandContext, TPluginDataChangeReason } from 'siyuan'
import { fetchSyncPost, getFrontend, Plugin, showMessage } from 'siyuan'
import PluginInfoString from '@/../plugin.json'
import { openSettingDialog } from '@/main'
import { TransportService } from '@/services/transportService'
import { DEFAULT_CONFIG, type TargetInstanceConfig, type TargetNotebook } from '@/types/transport'
import '@/index.scss'

// 注册插件专属 SVG 图标（支持自适应主题）
const TRANSPORT_ICON_SVG = `<symbol id="iconInstanceTransport" viewBox="0 0 170.1 170.1">
  <path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M69.2,169.8c-0.9,0-1.8-0.2-2.7-0.6c-2.5-1.1-4.1-3.5-4.1-6.2v-49.8c0-2.1,0.9-4,2.6-5.3c1.6-1.3,3.7-1.7,5.8-1.3l69.4,16.6l14-99.6c0.2-1.6-1.4-2.7-2.8-1.9L24.5,95.2l23.1,5.9c3.3,0.8,5.7,3.8,5.4,7.2c-0.4,4.3-4.4,7-8.4,6L5.1,104.2c-2.7-0.7-4.6-2.9-5-5.6c-0.4-2.7,0.9-5.4,3.3-6.8L159.9,1.1c2.2-1.3,5-1.2,7.2,0.2c2.1,1.4,3.3,4,2.9,6.5l-17.5,124.6c-0.3,1.9-1.3,3.6-2.9,4.7c-1.6,1.1-3.5,1.4-5.4,1l-68.3-16.3v25.6l13.6-12.7c2.5-2.3,6.3-2.8,9-0.7c3.4,2.6,3.5,7.5,0.5,10.3L73.8,168C72.5,169.2,70.9,169.8,69.2,169.8L69.2,169.8z"/>
  <path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M69.2,120c-1.6,0-3.2-0.6-4.5-1.7c-2.8-2.5-3-6.8-0.5-9.6l35.9-40.2c2.5-2.8,6.8-3,9.6-0.5c2.8,2.5,3,6.8,0.5,9.6l-35.9,40.2C72.9,119.3,71,120,69.2,120L69.2,120z"/>
</symbol>`

const STORAGE_NAME = 'transport-config.json'

let PluginInfo = {
  version: '',
}
try {
  PluginInfo = PluginInfoString
} catch {
  // 解析失败使用兜底
}
const { version } = PluginInfo

export default class InstanceTransportPlugin extends Plugin {
  public isMobile: boolean
  public isBrowser: boolean
  public isLocal: boolean
  public isElectron: boolean
  public isInWindow: boolean
  public platform: SyFrontendTypes
  public readonly version = version

  /** 插件运行时配置 */
  public config: TargetInstanceConfig = { ...DEFAULT_CONFIG }
  /** 配置更新监听回调（用于同步已打开的设置面板） */
  public onConfigUpdated?: (config: TargetInstanceConfig) => void

  async onload() {
    // 1. 注册专属图标
    this.addIcons(TRANSPORT_ICON_SVG)

    const frontEnd = getFrontend()
    this.platform = frontEnd as SyFrontendTypes
    this.isMobile = frontEnd === 'mobile' || frontEnd === 'browser-mobile'
    this.isBrowser = frontEnd.includes('browser')
    this.isLocal =
      location.href.includes('127.0.0.1')
      || location.href.includes('localhost')
    this.isInWindow = location.href.includes('window.html')

    try {
      require('@electron/remote').require('@electron/remote/main')
      this.isElectron = true
    } catch {
      this.isElectron = false
    }

    // 2. 加载持久化配置
    await this.loadPluginConfig()

    // 3. 注册文档树右键菜单事件（open-menu-doctree）
    this.eventBus.on('open-menu-doctree', ({ detail }) => {
      const instanceName = this.getTargetName()
      // 单篇文档
      if (detail.type === 'doc' && detail.items && detail.items.length > 0) {
        const item = detail.items[0]
        detail.menu.addItem({
          icon: 'iconInstanceTransport',
          label: `传送门：传送至${instanceName}`,
          click: async () => {
            await this.handleTransportDoc(item.id)
          },
        })
      }
      // 多篇文档批量选中
      else if (detail.type === 'docs' && detail.items && detail.items.length > 0) {
        const docIds = detail.items.map((it: any) => it.id).filter(Boolean)
        detail.menu.addItem({
          icon: 'iconInstanceTransport',
          label: `传送门：批量传送至${instanceName} (${docIds.length} 篇)`,
          click: async () => {
            await this.handleTransportDocs(docIds)
          },
        })
      }
    })

    // 4. 注册文档菜单事件（点击编辑器标题图标或面包屑“更多”）
    this.eventBus.on('click-editortitleicon', ({ detail }) => {
      const docId = detail.protyle?.block?.rootID || detail.data?.id
      if (docId) {
        detail.menu.addItem({
          icon: 'iconInstanceTransport',
          label: `传送门：传送至${this.getTargetName()}`,
          click: async () => {
            await this.handleTransportDoc(docId)
          },
        })
      }
    })

    this.eventBus.on('open-menu-breadcrumbmore', ({ detail }) => {
      const docId = detail.protyle?.block?.rootID
      if (docId) {
        detail.menu.addItem({
          icon: 'iconInstanceTransport',
          label: `传送门：传送至${this.getTargetName()}`,
          click: async () => {
            await this.handleTransportDoc(docId)
          },
        })
      }
    })

    // 5. 注册快捷键命令：传送当前打开的文档
    this.addCommand({
      langKey: 'transportCurrentDoc',
      langText: '传送门：传送当前文档至目标实例',
      hotkey: '⌥⇧T',
      execute: async (context: ICommandContext) => {
        await this.transportCurrentDoc(context)
      },
    })

    // 6. 注册顶栏图标入口：点击传送当前文档
    this.addTopBar({
      id: 'instance-transport-topbar',
      icon: 'iconInstanceTransport',
      title: '传送门',
      callback: () => {
        this.transportCurrentDoc()
      },
    })
  }

  async onLayoutReady() {
    console.log(`[${this.name}] Portal (Instance Transport) Plugin is ready.`)
  }

  /**
   * 数据变更生命周期回调
   */
  async onDataChanged(reason?: TPluginDataChangeReason): Promise<void> {
    console.log(`[${this.name}] onDataChanged triggered with reason:`, reason)
    await this.loadPluginConfig()
  }

  onunload() {
    console.log(`[${this.name}] unloaded.`)
  }

  /**
   * 卸载清理
   */
  async uninstall(): Promise<void> {
    await this.removeData(STORAGE_NAME).catch(() => {})
  }

  /**
   * 获取目标实例显示名称（默认为 '目标实例'）
   */
  public getTargetName(): string {
    return (this.config.targetName && this.config.targetName.trim()) || '目标实例'
  }

  /**
   * 加载插件持久化配置
   */
  private async loadPluginConfig() {
    try {
      const data = await this.loadData(STORAGE_NAME)
      if (data && typeof data === 'object') {
        this.config = { ...DEFAULT_CONFIG, ...data }
      } else {
        this.config = { ...DEFAULT_CONFIG }
      }
    } catch {
      this.config = { ...DEFAULT_CONFIG }
    }
  }

  /**
   * 保存插件配置
   */
  public async savePluginConfig(newConfig: TargetInstanceConfig, silent = false) {
    this.config = { ...newConfig }
    await this.saveData(STORAGE_NAME, this.config)
    if (this.onConfigUpdated) {
      this.onConfigUpdated(this.config)
    }
    if (!silent) {
      showMessage('传送门配置已保存！', 3000, 'info')
    }
  }

  /**
   * 打开设置面板
   */
  openSetting() {
    openSettingDialog(this, this.config, async (newConfig) => {
      await this.savePluginConfig(newConfig, true)
    })
  }

  /**
   * 传送当前活动的文档
   */
  public async transportCurrentDoc(context?: ICommandContext) {
    const activeDocId = this.getActiveDocId(context)

    if (activeDocId) {
      await this.handleTransportDoc(activeDocId)
    } else {
      showMessage('未检测到当前活动的文档编辑器', 3000, 'info')
    }
  }

  /**
   * 多重策略获取当前活动的文档 ID
   */
  private getActiveDocId(context?: ICommandContext): string | undefined {
    // 1. 尝试从快捷键或菜单命令上下文获取
    if (context?.protyle?.block?.rootID) {
      return context.protyle.block.rootID
    }

    // 辅助工具：从单个 protyle HTML 节点中解析 rootID
    const extractRootId = (el: Element | null): string | undefined => {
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

    // 2. 按优先级在 DOM 中查找最可能的活动 Protyle 编辑器容器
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
        const id = extractRootId(elements[i])
        if (id) return id
      }
    }

    // 3. 尝试从顶部面包屑按钮获取 (面包屑项通常包含 data-node-id)
    const breadcrumbItem = document.querySelector('.protyle-breadcrumb__bar .protyle-breadcrumb__item[data-node-id]')
    const breadcrumbId = breadcrumbItem?.getAttribute('data-node-id')
    if (breadcrumbId) return breadcrumbId

    // 4. 尝试全局任意带 data-doc-id 的元素
    const globalDocIdNode = document.querySelector('[data-doc-id]')
    const globalDocId = globalDocIdNode?.getAttribute('data-doc-id')
    if (globalDocId) return globalDocId

    return undefined
  }

  /**
   * 获取文档的人类可读标题
   */
  private async getDocTitle(docId: string): Promise<string> {
    try {
      const sqlRes = await fetchSyncPost('/api/query/sql', {
        stmt: `SELECT content FROM blocks WHERE id = '${docId}' LIMIT 1`,
      })
      if (sqlRes.code === 0 && sqlRes.data && sqlRes.data.length > 0) {
        return sqlRes.data[0].content || '未命名文档'
      }
    } catch (e) {
      console.error('获取文档标题失败:', e)
    }
    return '未命名文档'
  }

  /**
   * 自动重新探测思源实例，测试连接成功后更新目标地址与笔记本配置，并持久化保存
   * @returns 是否成功重新探测并测试连接更新
   */
  private async redetectAndUpdateTarget(): Promise<boolean> {
    if (!this.config.autoDetect) {
      return false
    }

    try {
      console.log('[传送门] 正在自动重新探测可用的思源实例...')
      const discoveredList = await TransportService.autoDiscoverInstances(undefined, undefined, this.config.targetUrl)
      if (!discoveredList || discoveredList.length === 0) {
        console.warn('[传送门] 自动重新探测未发现任何可用思源实例')
        return false
      }

      // 将与当前失败的 targetUrl 不同的候选实例排在前面，优先尝试切换到新实例
      const sortedCandidates = [...discoveredList].sort((a, b) => {
        const aIsCurrent = a.url === this.config.targetUrl
        const bIsCurrent = b.url === this.config.targetUrl
        if (aIsCurrent && !bIsCurrent) return 1
        if (!aIsCurrent && bIsCurrent) return -1
        return 0
      })

      for (const instance of sortedCandidates) {
        try {
          let notebooks: TargetNotebook[] = []
          let activeToken = this.config.apiToken

          try {
            notebooks = await TransportService.fetchTargetNotebooks(instance.url, activeToken)
          } catch (testErr: any) {
            // 智能容错：若因残留旧 Token 导致 401，尝试清空 Token 重连
            if (activeToken && testErr?.message?.includes('清空 API Token')) {
              activeToken = ''
              notebooks = await TransportService.fetchTargetNotebooks(instance.url, '')
              this.config.apiToken = ''
            } else {
              throw testErr
            }
          }

          if (notebooks && notebooks.length > 0) {
            console.log(`[传送门] 重新探测成功连通实例: ${instance.url}`)
            this.config.targetUrl = instance.url

            // 检查目标笔记本是否存在于新实例中
            const matchedNotebook = notebooks.find(nb => nb.id === this.config.targetNotebookId)
            if (matchedNotebook) {
              this.config.targetNotebookName = matchedNotebook.name
            } else {
              // 若原笔记本不存在，默认使用第一个可用笔记本
              this.config.targetNotebookId = notebooks[0].id
              this.config.targetNotebookName = notebooks[0].name
            }

            // 持久化保存更新后的配置
            await this.savePluginConfig(this.config, true)
            return true
          }
        } catch (err) {
          console.warn(`[传送门] 候选实例 ${instance.url} 连接测试未通过:`, err)
        }
      }
    } catch (e) {
      console.error('[传送门] 自动重新探测过程发生异常:', e)
    }

    return false
  }

  /**
   * 执行文档传送操作
   * 若开启自动探测且首次发送不成功，自动重新探测并测试连接成功后更新目标地址，再自动重发送一次
   */
  private async executeWithAutoRedetect<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } catch (firstErr: any) {
      if (!this.config.autoDetect) {
        throw firstErr
      }

      console.warn('[传送门] 首次发送不成功，尝试自动重新探测目标实例并重发:', firstErr)
      showMessage('[传送门] 首次发送未成功，正在自动重新探测目标实例...', 4000, 'info')

      const redetected = await this.redetectAndUpdateTarget()
      if (!redetected) {
        throw new Error(`首次发送失败，且自动重新探测可用实例未成功 (${firstErr.message || firstErr})`)
      }

      showMessage(`[传送门] 已更新目标实例为 ${this.config.targetUrl}，正在重试发送...`, 4000, 'info')
      return await action()
    }
  }

  /**
   * 处理单篇文档的一键传送
   */
  private async handleTransportDoc(docId: string) {
    if (!this.checkConfigured()) {
      return
    }

    const docTitle = await this.getDocTitle(docId)
    const initialInstanceName = this.getTargetName()
    const initialTargetNotebook = this.config.targetNotebookName || '默认笔记本'
    const initialTargetPath = TransportService.normalizePath(this.config.targetPath)
    const initialTargetLocation = initialTargetPath === '/' ? initialTargetNotebook : `${initialTargetNotebook}${initialTargetPath}`
    const notifyId = showMessage(`[传送门] 正在传送《${docTitle}》至${initialInstanceName} (${initialTargetLocation})...`, -1, 'info')

    try {
      const finalHPath = await this.executeWithAutoRedetect(async () => {
        return await TransportService.transportDoc(docId, docTitle, this.config)
      })
      const latestNotebook = this.config.targetNotebookName || '默认笔记本'
      const fullLocation = `${latestNotebook}${finalHPath}`
      showMessage(`✓ [传送门] 文档《${docTitle}》已成功传送至 ${this.getTargetName()}\n保存位置: ${fullLocation}`, 6000, 'info')
    } catch (err: any) {
      console.error('传送文档出错:', err)
      showMessage(`✗ [传送门] 传送失败: ${err.message || err}`, 6000, 'error')
    } finally {
      // 关闭正在传送中的 loading 提示
      const el = document.querySelector(`[data-id="${notifyId}"]`)
      if (el) {
        el.remove()
      }
    }
  }

  /**
   * 处理多篇文档的批量传送
   */
  private async handleTransportDocs(docIds: string[]) {
    if (!this.checkConfigured()) {
      return
    }

    const initialInstanceName = this.getTargetName()
    const initialTargetNotebook = this.config.targetNotebookName || '默认笔记本'
    const initialTargetPath = TransportService.normalizePath(this.config.targetPath)
    const initialTargetLocation = initialTargetPath === '/' ? initialTargetNotebook : `${initialTargetNotebook}${initialTargetPath}`
    const notifyId = showMessage(
      `[传送门] 正在批量传送 ${docIds.length} 篇文档至${initialInstanceName} (${initialTargetLocation})...`,
      -1,
      'info',
    )

    try {
      const finalHPath = await this.executeWithAutoRedetect(async () => {
        return await TransportService.transportDocs(docIds, this.config)
      })
      const latestNotebook = this.config.targetNotebookName || '默认笔记本'
      const fullLocation = `${latestNotebook}${finalHPath}`
      showMessage(`✓ [传送门] 已成功批量传送 ${docIds.length} 篇文档至 ${this.getTargetName()}\n保存位置: ${fullLocation}`, 6000, 'info')
    } catch (err: any) {
      console.error('批量传送文档出错:', err)
      showMessage(`✗ [传送门] 批量传送失败: ${err.message || err}`, 6000, 'error')
    } finally {
      const el = document.querySelector(`[data-id="${notifyId}"]`)
      if (el) {
        el.remove()
      }
    }
  }

  /**
   * 检查是否已完成基础配置，未配置时给予直观引导
   */
  private checkConfigured(): boolean {
    if (!this.config.targetUrl || !this.config.targetNotebookId) {
      showMessage('传送门尚未完成设置，请先配置目标实例地址及目标笔记本', 5000, 'error')
      this.openSetting()
      return false
    }
    return true
  }
}
