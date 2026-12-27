import type {
  AttributeViewConflict,
  AttributeViewResolutionMap,
} from './types/attributeView'
import type { TargetInstanceConfig } from './types/transport'
import {
  Dialog,
  getFrontend,
  Plugin,
} from 'siyuan'
import { createApp } from 'vue'
import AttributeViewConflictDialog from './components/AttributeViewConflictDialog.vue'
import SettingDialog from './components/SettingDialog.vue'
import {
  setI18nSource,
  t,
} from './utils/i18n'

let pluginInstance: Plugin | null = null
let activeSettingDialog: Dialog | null = null
let activeVueApp: any = null

export function setPlugin(plugin: Plugin): void {
  pluginInstance = plugin
  setI18nSource(plugin?.i18n)
}

export function getPlugin(): Plugin {
  return pluginInstance!
}

/**
 * 弹出传送门设置面板
 */
export function openSettingDialog(
  plugin: Plugin,
  currentConfig: TargetInstanceConfig,
  onSave: (config: TargetInstanceConfig) => void,
): Dialog {
  // 若已有打开的设置弹窗，先关闭旧弹窗避免重复叠加
  if (activeSettingDialog) {
    try {
      activeSettingDialog.destroy()
    } catch (e) {
      console.warn('关闭旧设置弹窗失败:', e)
    }
    activeSettingDialog = null
  }

  setPlugin(plugin)

  const isMobile = getFrontend() === 'mobile' || getFrontend() === 'browser-mobile'
  const mountId = `instance-transport-setting-${Date.now()}`

  // 关键修复：通过 content 参数传入挂载元素，思源笔记会将该节点渲染在 .b3-dialog__container > .b3-dialog__body 内部
  const dialog = new Dialog({
    title: t('settingDialogTitle'),
    content: `<div id="${mountId}"></div>`,
    width: isMobile ? '92vw' : '580px',
    destroyCallback: () => {
      if (activeVueApp) {
        activeVueApp.unmount()
        activeVueApp = null
      }
      activeSettingDialog = null
    },
  })

  activeSettingDialog = dialog

  // 从弹窗主体内部精准获取挂载目标节点
  const mountTarget = dialog.element.querySelector(`#${mountId}`)
  if (!mountTarget) {
    dialog.destroy()
    throw new Error('未找到弹窗内部挂载容器')
  }

  const vueApp = createApp(SettingDialog, {
    initialConfig: currentConfig,
    onChange: (newConfig: TargetInstanceConfig) => {
      onSave(newConfig)
    },
  })

  activeVueApp = vueApp
  vueApp.mount(mountTarget)

  return dialog
}

/**
 * 弹出数据库冲突对比弹窗，等待用户选择覆盖、复制数据库发送或取消发送。
 * 用户取消或直接关闭弹窗时返回 null。
 */
export function openAttributeViewConflictDialog(
  conflicts: AttributeViewConflict[],
): Promise<AttributeViewResolutionMap | null> {
  return new Promise((resolve) => {
    const isMobile = getFrontend() === 'mobile' || getFrontend() === 'browser-mobile'
    const mountId = `instance-transport-av-conflict-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    let settled = false
    let vueApp: any = null

    const finish = (result: AttributeViewResolutionMap | null) => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const dialog = new Dialog({
      title: t('avConflictDialogTitle'),
      content: `<div id="${mountId}"></div>`,
      width: isMobile ? '94vw' : '640px',
      destroyCallback: () => {
        if (vueApp) {
          vueApp.unmount()
          vueApp = null
        }
        finish(null)
      },
    })

    const mountTarget = dialog.element.querySelector(`#${mountId}`)
    if (!mountTarget) {
      dialog.destroy()
      finish(null)
      return
    }

    vueApp = createApp(AttributeViewConflictDialog, {
      conflicts,
      onConfirm: (resolutions: AttributeViewResolutionMap) => {
        finish(resolutions)
        dialog.destroy()
      },
      onCancel: () => {
        finish(null)
        dialog.destroy()
      },
    })

    vueApp.mount(mountTarget)
  })
}
