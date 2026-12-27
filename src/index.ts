import type {
  ICommandContext,
  TPluginDataChangeReason,
} from 'siyuan'
import type {
  AttributeViewOverwriteSummary,
  AttributeViewResolutionMap,
} from '@/types/attributeView'
import type {
  TargetInstanceConfig,
  TargetNotebook,
} from '@/types/transport'
import {
  confirm,
  fetchSyncPost,
  getFrontend,
  hideMessage,
  Plugin,
  showMessage,
} from 'siyuan'
import PluginInfoString from '@/../plugin.json'
import {
  openAttributeViewConflictDialog,
  openSettingDialog,
} from '@/main'
import {
  applyAttributeViewOverwrites,
  collectDocAttributeViewIds,
  detectAttributeViewConflicts,
} from '@/services/attributeViewService'
import {
  isStaleTokenError,
  TransportService,
} from '@/services/transportService'
import { DEFAULT_CONFIG } from '@/types/transport'
import { resolveActiveDocIdDetailed } from '@/utils/activeDoc'
import {
  setI18nSource,
  t,
} from '@/utils/i18n'
import { escapeSqlLiteral } from '@/utils/sql'

// 注册插件专属 SVG 图标（支持自适应主题）
const TRANSPORT_ICON_SVG = `<symbol id="iconInstanceTransport" viewBox="0 0 170.1 170.1">
  <path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M69.2,169.8c-0.9,0-1.8-0.2-2.7-0.6c-2.5-1.1-4.1-3.5-4.1-6.2v-49.8c0-2.1,0.9-4,2.6-5.3c1.6-1.3,3.7-1.7,5.8-1.3l69.4,16.6l14-99.6c0.2-1.6-1.4-2.7-2.8-1.9L24.5,95.2l23.1,5.9c3.3,0.8,5.7,3.8,5.4,7.2c-0.4,4.3-4.4,7-8.4,6L5.1,104.2c-2.7-0.7-4.6-2.9-5-5.6c-0.4-2.7,0.9-5.4,3.3-6.8L159.9,1.1c2.2-1.3,5-1.2,7.2,0.2c2.1,1.4,3.3,4,2.9,6.5l-17.5,124.6c-0.3,1.9-1.3,3.6-2.9,4.7c-1.6,1.1-3.5,1.4-5.4,1l-68.3-16.3v25.6l13.6-12.7c2.5-2.3,6.3-2.8,9-0.7c3.4,2.6,3.5,7.5,0.5,10.3L73.8,168C72.5,169.2,70.9,169.8,69.2,169.8L69.2,169.8z"/>
  <path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M69.2,120c-1.6,0-3.2-0.6-4.5-1.7c-2.8-2.5-3-6.8-0.5-9.6l35.9-40.2c2.5-2.8,6.8-3,9.6-0.5c2.8,2.5,3,6.8,0.5,9.6l-35.9,40.2C72.9,119.3,71,120,69.2,120L69.2,120z"/>
</symbol>`

const STORAGE_NAME = 'transport-config.json'

/** 进度消息安全兜底超时：编排意外挂起时强制关闭，避免 -1 消息永久滞留 */
const PROGRESS_SAFETY_TIMEOUT_MS = 120000

/**
 * 格式化数据库覆盖/复制处理结果摘要（用于拼接在传送成功提示末尾）
 */
function formatAvOverwriteSummary(summary: AttributeViewOverwriteSummary | null): string {
  if (!summary) return ''
  const parts: string[] = []
  if (summary.overwrittenCount > 0) {
    parts.push(t('avSummaryOverwritten', { count: summary.overwrittenCount }))
  }
  if (summary.copiedCount > 0) {
    parts.push(t('avSummaryCopied', { count: summary.copiedCount }))
  }
  if (summary.backupPaths.length > 0) {
    parts.push(t('avSummaryBackups', { count: summary.backupPaths.length }))
  }
  let suffix = parts.length ? t('avSummaryPrefix', { parts: parts.join('，') }) : ''
  if (summary.warnings.length > 0) {
    suffix += t('avSummaryWarningPrefix', { warnings: summary.warnings.join('；') })
  }
  return suffix
}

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
  public readonly version = version

  /** 插件运行时配置 */
  public config: TargetInstanceConfig = { ...DEFAULT_CONFIG }
  /** 配置更新监听回调（用于同步已打开的设置面板） */
  public onConfigUpdated?: (config: TargetInstanceConfig) => void
  /** 插件卸载标志：阻止启动静默探测等异步续体在卸载后写入配置 */
  private isUnloaded = false

  async onload() {
    setI18nSource(this.i18n)

    // 1. 注册专属图标
    this.addIcons(TRANSPORT_ICON_SVG)

    this.isMobile = getFrontend() === 'mobile' || getFrontend() === 'browser-mobile'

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
          label: t('menuTransportTo', { name: instanceName }),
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
          label: t('menuBatchTransportTo', {
            name: instanceName,
            count: docIds.length,
          }),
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
          label: t('menuTransportTo', { name: this.getTargetName() }),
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
          label: t('menuTransportTo', { name: this.getTargetName() }),
          click: async () => {
            await this.handleTransportDoc(docId)
          },
        })
      }
    })

    // 5. 注册快捷键命令：传送当前打开的文档
    this.addCommand({
      langKey: 'transportCurrentDoc',
      langText: t('transportCurrentDoc'),
      hotkey: '⌥⇧T',
      execute: async (context: ICommandContext) => {
        await this.transportCurrentDoc(context)
      },
    })

    // 6. 注册顶栏图标入口：点击传送当前文档
    this.addTopBar({
      id: 'instance-transport-topbar',
      icon: 'iconInstanceTransport',
      title: t('pluginName'),
      callback: () => {
        this.transportCurrentDoc()
      },
    })
  }

  async onLayoutReady() {
    if (this.config.autoDetect && this.config.targetUrl) {
      void this.ensureTargetReachableOnReady()
    }
  }

  /**
   * 启动时静默检查目标实例是否可达；
   * 若端口已失效（如目标思源重启换了动态端口），后台自动重探测并更新配置，
   * 避免用户首次发送时必然撞上旧端口。
   */
  private async ensureTargetReachableOnReady(): Promise<void> {
    const initialUrl = this.config.targetUrl
    if (!initialUrl || !this.config.autoDetect || this.isUnloaded) {
      return
    }
    try {
      const alive = await TransportService.checkIsSiyuanInstance(initialUrl, 800)
      if (alive || this.isUnloaded) {
        return
      }
      // 探测期间用户若已手动变更目标地址或关闭自动探测，不再覆盖
      if (!this.config.autoDetect || this.config.targetUrl !== initialUrl) {
        return
      }
      await this.redetectAndUpdateTarget()
    } catch (e) {
      console.warn('[传送门] 启动静默探测异常:', e)
    }
  }

  /**
   * 数据变更生命周期回调
   */
  async onDataChanged(_reason?: TPluginDataChangeReason): Promise<void> {
    await this.loadPluginConfig()
  }

  onunload() {
    this.isUnloaded = true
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
    return (this.config.targetName && this.config.targetName.trim()) || t('defaultTargetName')
  }

  /**
   * 加载插件持久化配置
   *
   * 跨设备同步仲裁：仅当磁盘 revision 不低于内存时接受磁盘快照
   * （缺失 revision 视为手动编辑/旧版本配置，总是接受），
   * 防止另一设备的旧同步快照回退本机刚保存的新配置。
   */
  private async loadPluginConfig() {
    const memoryRevision = typeof this.config.revision === 'number' ? this.config.revision : 0
    try {
      const data = await this.loadData(STORAGE_NAME)
      if (data && typeof data === 'object') {
        const diskConfig = {
          ...DEFAULT_CONFIG,
          ...data,
        } as TargetInstanceConfig
        const diskRevision = typeof diskConfig.revision === 'number' ? diskConfig.revision : 0
        if (diskRevision === 0 || diskRevision >= memoryRevision) {
          this.config = diskConfig
        }
      } else if (memoryRevision === 0) {
        this.config = { ...DEFAULT_CONFIG }
      }
    } catch {
      if (memoryRevision === 0) {
        this.config = { ...DEFAULT_CONFIG }
      }
    }
  }

  /**
   * 保存插件配置
   *
   * 先落盘成功再更新内存：saveData 失败时保持内存配置不变，
   * 避免内存与磁盘分叉后编排层读到未持久化的状态。
   */
  public async savePluginConfig(newConfig: TargetInstanceConfig, _silent = false) {
    const nextConfig: TargetInstanceConfig = {
      ...newConfig,
      revision: Date.now(),
    }
    await this.saveData(STORAGE_NAME, nextConfig)
    this.config = nextConfig
    if (this.onConfigUpdated) {
      this.onConfigUpdated(this.config)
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
   *
   * 低置信度兜底命中（焦点不明确时的全局 protyle/面包屑解析）可能拿到
   * 非当前窗口的文档，先弹出确认框再传送，避免静默传错（SM-18）
   */
  public async transportCurrentDoc(context?: ICommandContext) {
    const resolution = resolveActiveDocIdDetailed(context)

    if (!resolution) {
      showMessage(t('noActiveDoc'), 3000, 'info')
      return
    }

    if (resolution.fromFallback) {
      const docTitle = await this.getDocTitle(resolution.docId)
      const confirmed = await new Promise<boolean>((resolve) => {
        confirm(
          t('confirmTargetTitle'),
          t('confirmTargetBody', { title: docTitle }),
          () => resolve(true),
          () => resolve(false),
        )
      })
      if (!confirmed) {
        showMessage(t('transportCancelled'), 3000, 'info')
        return
      }
    }

    await this.handleTransportDoc(resolution.docId)
  }

  /**
   * 获取文档的人类可读标题
   */
  private async getDocTitle(docId: string): Promise<string> {
    try {
      const sqlRes = await fetchSyncPost('/api/query/sql', {
        stmt: `SELECT content FROM blocks WHERE id = '${escapeSqlLiteral(docId)}' LIMIT 1`,
      })
      if (sqlRes.code === 0 && sqlRes.data && sqlRes.data.length > 0) {
        return sqlRes.data[0].content || t('untitledDoc')
      }
    } catch (e) {
      console.error('获取文档标题失败:', e)
    }
    return t('untitledDoc')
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
            if (activeToken && isStaleTokenError(testErr)) {
              activeToken = ''
              notebooks = await TransportService.fetchTargetNotebooks(instance.url, '')
            } else {
              throw testErr
            }
          }

          if (notebooks && notebooks.length > 0) {
            // 组装新配置快照，连接测试通过后整体持久化，不再直接变异内存配置
            // （savePluginConfig 先落盘后更新内存，落盘失败时内存保持原状可继续重试）
            const nextConfig: TargetInstanceConfig = {
              ...this.config,
              targetUrl: instance.url,
              apiToken: activeToken,
            }
            const notebookSwitched = !notebooks.some((nb) => nb.id === this.config.targetNotebookId)
            if (!notebookSwitched) {
              const matchedNotebook = notebooks.find((nb) => nb.id === this.config.targetNotebookId)
              if (matchedNotebook) {
                nextConfig.targetNotebookName = matchedNotebook.name
              }
            } else {
              // 若原笔记本不存在，默认使用第一个可用笔记本
              nextConfig.targetNotebookId = notebooks[0].id
              nextConfig.targetNotebookName = notebooks[0].name
            }

            if (this.isUnloaded) {
              return false
            }
            await this.savePluginConfig(nextConfig, true)

            // 目标笔记本被调整时明确告知，不再静默改变传送去向
            if (notebookSwitched) {
              showMessage(t('notebookSwitchedTip', { name: nextConfig.targetNotebookName }), 6000, 'info')
            }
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
      showMessage(t('autoRedetecting'), 4000, 'info')

      const targetUrlBefore = this.config.targetUrl
      const redetected = await this.redetectAndUpdateTarget()
      if (!redetected) {
        throw new Error(t('autoRedetectFailed', { error: firstErr.message || firstErr }))
      }

      // 目标实例被切换时明确标注来源，让用户知晓文档实际送往何处
      const urlSwitched = this.config.targetUrl !== targetUrlBefore
      showMessage(
        t('autoRedetectRetrying', {
          url: this.config.targetUrl,
          suffix: urlSwitched ? t('autoRedetectSwitchedFrom', { url: targetUrlBefore }) : '',
        }),
        4000,
        'info',
      )
      return await action()
    }
  }

  /**
   * 初始目标位置展示文案（笔记本 + 保存路径，用于传送进行中的提示）
   */
  private getInitialTargetLocation(): string {
    const targetNotebook = this.config.targetNotebookName || t('defaultNotebook')
    const targetPath = TransportService.normalizePath(this.config.targetPath)
    return targetPath === '/' ? targetNotebook : `${targetNotebook}${targetPath}`
  }

  /**
   * 传送编排公共流程：进度提示 → 执行（含自动重探测重试）→ 成功/失败提示 → 关闭进度提示
   *
   * 进度消息通过稳定的 messageId 原地更新并用 hideMessage 可靠关闭，
   * 不再依赖 showMessage 的内部 DOM 结构；另设 120s 安全兜底。
   */
  private async runTransportFlow(options: {
    progressText: string
    successText: (finalHPath: string) => string
    action: (onProgress: (text: string) => void) => Promise<string>
    errorLogLabel: string
    errorMessageLabel: string
  }): Promise<void> {
    const {
      progressText,
      successText,
      action,
      errorLogLabel,
      errorMessageLabel,
    } = options
    const progressMessageId = `transport-progress-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const showProgress = (text: string) => {
      // 相同 messageId 的 showMessage 会原地复用更新同一消息元素
      showMessage(text, -1, 'info', progressMessageId)
    }

    showProgress(progressText)
    const progressSafetyTimer = setTimeout(
      () => hideMessage(progressMessageId),
      PROGRESS_SAFETY_TIMEOUT_MS,
    )

    try {
      const finalHPath = await this.executeWithAutoRedetect(() => action(showProgress))
      showMessage(successText(finalHPath), 6000, 'info')
    } catch (err: any) {
      console.error(`${errorLogLabel}:`, err)
      showMessage(
        t('errorToast', {
          label: errorMessageLabel,
          error: err.message || err,
        }),
        6000,
        'error',
      )
    } finally {
      clearTimeout(progressSafetyTimer)
      hideMessage(progressMessageId)
    }
  }

  /**
   * 传送前检查待发送文档是否包含数据库，并在目标端发现重复时弹出对比决策框
   *
   * 安全防护：记录规划时的目标实例地址与笔记本 ID；若后续因自动重探测
   * 切换了目标，则跳过覆盖并写入警告，防止持旧实例的 `targetAvId` 误覆盖新实例。
   */
  private async prepareAttributeViewSync(docIds: string[]): Promise<{
    cancelled: boolean
    onAfterImport?: (importedDocIds: string[]) => Promise<void>
    getSummarySuffix: () => string
  }> {
    let overwriteSummary: AttributeViewOverwriteSummary | null = null
    const getSummarySuffix = (): string => formatAvOverwriteSummary(overwriteSummary)

    const collected = await collectDocAttributeViewIds(docIds)
    if (!collected.allAvIds.length) {
      return {
        cancelled: false,
        getSummarySuffix,
      }
    }

    let conflicts
    try {
      conflicts = await detectAttributeViewConflicts(collected, this.config)
    } catch (err: any) {
      const continueAsCopy = await new Promise<boolean>((resolve) => {
        confirm(
          t('avConflictDetectFailedTitle'),
          t('avConflictDetectFailedBody', { error: err?.message || err }),
          () => resolve(true),
          () => resolve(false),
        )
      })
      if (!continueAsCopy) {
        showMessage(t('transportCancelled'), 3000, 'info')
        return {
          cancelled: true,
          getSummarySuffix,
        }
      }
      return {
        cancelled: false,
        getSummarySuffix,
      }
    }

    if (!conflicts.length) {
      return {
        cancelled: false,
        getSummarySuffix,
      }
    }

    const resolutions: AttributeViewResolutionMap | null = await openAttributeViewConflictDialog(conflicts)
    if (!resolutions) {
      showMessage(t('transportCancelled'), 3000, 'info')
      return {
        cancelled: true,
        getSummarySuffix,
      }
    }

    const hasOverwrite = Object.values(resolutions).some((r) => r.action === 'overwrite' && r.targetAvId)
    const copiedCount = Object.values(resolutions).filter((r) => r.action === 'copy').length
    if (!hasOverwrite) {
      overwriteSummary = {
        overwrittenCount: 0,
        copiedCount,
        backupPaths: [],
        warnings: [],
      }
      return {
        cancelled: false,
        getSummarySuffix,
      }
    }

    const plannedTargetUrl = TransportService.cleanBaseUrl(this.config.targetUrl)
    const plannedNotebookId = this.config.targetNotebookId

    return {
      cancelled: false,
      onAfterImport: async (importedDocIds: string[]) => {
        const currentTargetUrl = TransportService.cleanBaseUrl(this.config.targetUrl)
        if (currentTargetUrl !== plannedTargetUrl || this.config.targetNotebookId !== plannedNotebookId) {
          overwriteSummary = {
            overwrittenCount: 0,
            copiedCount,
            backupPaths: [],
            warnings: [t('avOverwriteSkippedTargetChanged')],
          }
          return
        }
        overwriteSummary = await applyAttributeViewOverwrites(
          importedDocIds,
          collected,
          resolutions,
          this.config,
        )
      },
      getSummarySuffix,
    }
  }

  /**
   * 公共传送前置入口：配置校验 → 数据库冲突准备 → 取消检查 → 启动传送编排
   */
  private async executeTransportAction(
    docIds: string[],
    buildFlow: (avPlan: {
      onAfterImport?: (importedDocIds: string[]) => Promise<void>
      getSummarySuffix: () => string
    }) => Promise<{
      progressText: string
      successText: (finalHPath: string) => string
      action: (onProgress: (text: string) => void) => Promise<string>
      errorLogLabel: string
      errorMessageLabel: string
    }>,
  ): Promise<void> {
    if (!this.checkConfigured()) {
      return
    }

    const avPlan = await this.prepareAttributeViewSync(docIds)
    if (avPlan.cancelled) {
      return
    }

    const flowOptions = await buildFlow(avPlan)
    await this.runTransportFlow(flowOptions)
  }

  /**
   * 处理单篇文档的一键传送
   */
  private async handleTransportDoc(docId: string) {
    await this.executeTransportAction([docId], async (avPlan) => {
      const docTitle = await this.getDocTitle(docId)
      return {
        progressText: t('progressSingle', {
          title: docTitle,
          target: this.getTargetName(),
          location: this.getInitialTargetLocation(),
        }),
        action: () =>
          TransportService.transportDoc(
            docId,
            docTitle,
            this.config,
            avPlan.onAfterImport ? { onAfterImport: avPlan.onAfterImport } : undefined,
          ),
        // 成功文案在动作完成后求值，以反映自动重探测可能更新的最新配置与数据库覆盖摘要
        successText: (finalHPath) =>
          t('successSingle', {
            title: docTitle,
            target: this.getTargetName(),
            notebook: this.config.targetNotebookName || t('defaultNotebook'),
            path: finalHPath,
            avSummary: avPlan.getSummarySuffix(),
          }),
        errorLogLabel: '传送文档出错',
        errorMessageLabel: t('errorSingleLabel'),
      }
    })
  }

  /**
   * 处理多篇文档的批量传送
   */
  private async handleTransportDocs(docIds: string[]) {
    await this.executeTransportAction(docIds, async (avPlan) => ({
      progressText: t('progressBatch', {
        count: docIds.length,
        target: this.getTargetName(),
        location: this.getInitialTargetLocation(),
      }),
      action: (onProgress) =>
        TransportService.transportDocs(docIds, this.config, {
          onProgress,
          ...(avPlan.onAfterImport ? { onAfterImport: avPlan.onAfterImport } : {}),
        }),
      successText: (finalHPath) =>
        t('successBatch', {
          count: docIds.length,
          target: this.getTargetName(),
          notebook: this.config.targetNotebookName || t('defaultNotebook'),
          path: finalHPath,
          avSummary: avPlan.getSummarySuffix(),
        }),
      errorLogLabel: '批量传送文档出错',
      errorMessageLabel: t('errorBatchLabel'),
    }))
  }

  /**
   * 检查是否已完成基础配置，未配置时给予直观引导
   */
  private checkConfigured(): boolean {
    if (!this.config.targetUrl || !this.config.targetNotebookId) {
      showMessage(t('notConfigured'), 5000, 'error')
      this.openSetting()
      return false
    }
    return true
  }
}
