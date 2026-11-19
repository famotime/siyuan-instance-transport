import type { TargetInstanceConfig } from './types/transport'
import {
  Dialog,
  getFrontend,
  Plugin,
} from 'siyuan'
import { createApp } from 'vue'
import SettingDialog from './components/SettingDialog.vue'

let pluginInstance: Plugin | null = null
let activeSettingDialog: Dialog | null = null
let activeVueApp: any = null

export function setPlugin(plugin: Plugin): void {
  pluginInstance = plugin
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
    title: '传送门设置',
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
