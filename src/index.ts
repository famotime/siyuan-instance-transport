import type { ICommandContext, TPluginDataChangeReason } from 'siyuan'
import { fetchSyncPost, getFrontend, Plugin, showMessage } from 'siyuan'
import PluginInfoString from '@/../plugin.json'
import { openSettingDialog } from '@/main'
import { TransportService } from '@/services/transportService'
import { DEFAULT_CONFIG, type TargetInstanceConfig } from '@/types/transport'
import '@/index.scss'

// 注册插件专属 SVG 图标（传送/双向同步风格，支持自适应主题）
const TRANSPORT_ICON_SVG = `<symbol id="iconInstanceTransport" viewBox="0 0 1024 1024">
  <path fill="currentColor" d="M725.333333 192H298.666667c-58.88 0-106.666667 47.786667-106.666667 106.666667v426.666666c0 58.88 47.786667 106.666667 106.666667 106.666667h426.666666c58.88 0 106.666667-47.786667 106.666667-106.666667V298.666667c0-58.88-47.786667-106.666667-106.666667-106.666667z m42.666667 533.333333c0 23.466667-19.2 42.666667-42.666667 42.666667H298.666667c-23.466667 0-42.666667-19.2-42.666667-42.666667V298.666667c0-23.466667 19.2-42.666667 42.666667-42.666667h426.666666c23.466667 0 42.666667 19.2 42.666667 42.666667v426.666666z"/>
  <path fill="currentColor" d="M640 469.333333H384c-17.066667 0-32 14.933333-32 32s14.933333 32 32 32h256c17.066667 0 32-14.933333 32-32s-14.933333-32-32-32z"/>
  <path fill="currentColor" d="M533.333333 362.666667l106.666667 106.666666c12.8 12.8 32 12.8 44.8 0s12.8-32 0-44.8l-128-128c-12.8-12.8-32-12.8-44.8 0l-128 128c-12.8 12.8-12.8 32 0 44.8 12.8 12.8 32 12.8 44.8 0l104.533333-106.666666z"/>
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
      // 单篇文档
      if (detail.type === 'doc' && detail.items && detail.items.length > 0) {
        const item = detail.items[0]
        detail.menu.addItem({
          icon: 'iconInstanceTransport',
          label: '传送门：传送至测试实例',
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
          label: `传送门：批量传送至测试实例 (${docIds.length} 篇)`,
          click: async () => {
            await this.handleTransportDocs(docIds)
          },
        })
      }
    })

    // 4. 注册快捷键命令：传送当前打开的文档
    this.addCommand({
      langKey: 'transportCurrentDoc',
      langText: '传送门：传送当前文档至测试实例',
      hotkey: '⌥⇧T',
      execute: async (context: ICommandContext) => {
        let activeDocId = context.protyle?.block?.rootID
        if (!activeDocId) {
          // 尝试从活动窗口或 DOM 中推导活动文档 ID
          const activeEditor = document.querySelector('.layout__wnd--active .protyle-content')
          activeDocId = activeEditor?.getAttribute('data-doc-id') || undefined
        }

        if (activeDocId) {
          await this.handleTransportDoc(activeDocId)
        } else {
          showMessage('未检测到当前活动的文档编辑器', 3000, 'info')
        }
      },
    })

    // 5. 注册顶栏图标入口：点击调出传送配置面板
    this.addTopBar({
      id: 'instance-transport-topbar',
      icon: 'iconInstanceTransport',
      title: '传送门设置',
      callback: () => {
        this.openSetting()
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
   * 处理单篇文档的一键传送
   */
  private async handleTransportDoc(docId: string) {
    if (!this.checkConfigured()) {
      return
    }

    const docTitle = await this.getDocTitle(docId)
    const targetName = this.config.targetNotebookName || '默认笔记本'
    const notifyId = showMessage(`[传送门] 正在传送《${docTitle}》至测试实例 (${targetName})...`, -1, 'info')

    try {
      await TransportService.transportDoc(docId, docTitle, this.config)
      showMessage(`✓ [传送门] 文档《${docTitle}》已成功传送至测试实例！`, 4000, 'info')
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

    const targetName = this.config.targetNotebookName || '默认笔记本'
    const notifyId = showMessage(
      `[传送门] 正在批量传送 ${docIds.length} 篇文档至测试实例 (${targetName})...`,
      -1,
      'info',
    )

    try {
      await TransportService.transportDocs(docIds, this.config)
      showMessage(`✓ [传送门] 已成功批量传送 ${docIds.length} 篇文档至测试实例！`, 4000, 'info')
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
      showMessage('传送门尚未完成设置，请先配置测试实例地址及目标笔记本', 5000, 'error')
      this.openSetting()
      return false
    }
    return true
  }
}
