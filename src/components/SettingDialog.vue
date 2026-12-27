<template>
  <div class="setting-container">
    <div class="setting-content-body">
      <div class="setting-group">
        <!-- 实例名称 -->
        <label class="fn__flex b3-label setting-row setting-row--center">
          <div class="fn__flex-1 setting-label-wrap">
            <span class="setting-title">{{ t('settingTargetName') }}</span>
            <InfoTooltip :text="t('settingTargetNameDesc')" />
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.targetName"
            type="text"
            class="b3-text-field fn__flex-center"
            :placeholder="t('defaultTargetName')"
            style="width: 260px;"
          />
        </label>

        <!-- 目标实例地址 -->
        <div class="fn__flex b3-label setting-row">
          <div class="fn__flex-1 setting-label-wrap setting-label-wrap--top">
            <span class="setting-title">{{ t('settingTargetUrl') }}</span>
            <InfoTooltip :text="form.autoDetect ? t('settingTargetUrlDescAuto') : t('settingTargetUrlDescManual')" />
          </div>
          <span class="fn__space"></span>
          <div class="target-url-wrapper">
            <!-- 输入框与后置自动探测开关 -->
            <div class="url-input-row">
              <input
                v-model="form.targetUrl"
                type="text"
                class="b3-text-field fn__flex-center url-input"
                :class="{ 'is-disabled': form.autoDetect }"
                :disabled="form.autoDetect"
                placeholder="http://127.0.0.1:6517"
              />
              <label
                class="auto-detect-inline"
                :title="t('settingAutoDetectTitle')"
              >
                <input
                  v-model="form.autoDetect"
                  type="checkbox"
                  class="b3-switch fn__flex-center"
                  @change="handleAutoDetectToggle"
                />
                <span class="switch-label">{{ t('settingAutoDetect') }}</span>
              </label>
            </div>

            <!-- 未开启自动探测：展示快速端口填充 -->
            <div
              v-if="!form.autoDetect"
              class="quick-ports"
            >
              <span class="quick-label">{{ t('settingQuickFill') }}</span>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                @click="form.targetUrl = 'http://127.0.0.1:3158'"
              >
                3158
              </button>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                @click="form.targetUrl = 'http://127.0.0.1:6806'"
              >
                6806
              </button>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                @click="form.targetUrl = 'http://127.0.0.1:6517'"
              >
                6517
              </button>
            </div>

            <!-- 开启自动探测：展示探测状态与醒目的重新探测按钮 -->
            <DiscoveryStatusBar
              v-else
              :discovering="discovering"
              :has-triggered-discovery="hasTriggeredDiscovery"
              :target-url="form.targetUrl"
              :instances="discoveredInstances"
              @refresh="triggerDiscovery"
            />

            <!-- 探测到多个实例时：展示候选列表让用户选择发送目标 -->
            <InstanceList
              v-if="form.autoDetect && discoveredInstances.length > 1"
              :instances="discoveredInstances"
              :selected-url="form.targetUrl"
              @select="selectTargetInstance"
            />
          </div>
        </div>

        <!-- API Token -->
        <label class="fn__flex b3-label setting-row setting-row--center">
          <div class="fn__flex-1 setting-label-wrap">
            <span class="setting-title">{{ t('settingApiToken') }}</span>
            <InfoTooltip :text="t('settingApiTokenDesc')" />
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.apiToken"
            type="password"
            class="b3-text-field fn__flex-center"
            :placeholder="t('settingApiTokenPlaceholder')"
            style="width: 260px;"
          />
        </label>

        <!-- 目标路径：笔记本选择与保存路径输入 -->
        <label class="fn__flex b3-label setting-row">
          <div class="fn__flex-1 setting-label-wrap setting-label-wrap--top">
            <span class="setting-title">{{ t('settingTargetPath') }}</span>
            <InfoTooltip :text="t('settingTargetPathDesc')" />
          </div>
          <span class="fn__space"></span>
          <div class="path-selection">
            <div class="path-input-group">
              <select
                v-model="form.targetNotebookId"
                class="b3-select fn__flex-center notebook-select"
              >
                <option
                  value=""
                  disabled
                >{{ t('settingSelectNotebook') }}</option>
                <option
                  v-for="nb in notebooks"
                  :key="nb.id"
                  :value="nb.id"
                >
                  {{ nb.name }}
                </option>
              </select>
              <input
                v-model="form.targetPath"
                type="text"
                class="b3-text-field fn__flex-center path-input"
                :placeholder="t('settingTargetPathPlaceholder')"
              />
            </div>
            <button
              type="button"
              class="b3-button b3-button--outline test-btn"
              :disabled="testing"
              @click="testAndFetchNotebooks"
            >
              {{ testing ? t('settingTesting') : t('settingTestConnection') }}
            </button>
          </div>
        </label>

        <!-- 状态提示文字 -->
        <div
          v-if="statusMsg"
          class="status-bar"
          :class="statusType"
        >
          {{ statusMsg }}
        </div>

        <!-- 选项开关：自动重载目标端文件树 -->
        <label class="fn__flex b3-label setting-row setting-row--center">
          <div class="fn__flex-1 setting-label-wrap">
            <span class="setting-title">{{ t('settingAutoReloadTree') }}</span>
            <InfoTooltip :text="t('settingAutoReloadTreeDesc')" />
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.autoReloadTree"
            type="checkbox"
            class="b3-switch fn__flex-center"
          />
        </label>

        <!-- 选项开关：目标端推送气泡 -->
        <label class="fn__flex b3-label setting-row setting-row--center">
          <div class="fn__flex-1 setting-label-wrap">
            <span class="setting-title">{{ t('settingRemoteNotify') }}</span>
            <InfoTooltip :text="t('settingRemoteNotifyDesc')" />
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.remoteNotify"
            type="checkbox"
            class="b3-switch fn__flex-center"
          />
        </label>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type {
  DiscoveredInstance,
  TargetInstanceConfig,
  TargetNotebook,
} from '@/types/transport'
import {
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue'
import DiscoveryStatusBar from '@/components/setting/DiscoveryStatusBar.vue'
import InfoTooltip from '@/components/setting/InfoTooltip.vue'
import InstanceList from '@/components/setting/InstanceList.vue'
import { getPlugin } from '@/main'
import {
  isStaleTokenError,
  TransportService,
} from '@/services/transportService'
import { t } from '@/utils/i18n'

const props = defineProps<{
  initialConfig: TargetInstanceConfig
}>()

const emit = defineEmits<{
  (e: 'change', config: TargetInstanceConfig): void
}>()

const form = reactive<TargetInstanceConfig>({
  ...props.initialConfig,
})

// 若初始配置已指定笔记本，预填充至选项列表避免下拉框空白
const notebooks = ref<TargetNotebook[]>(
  props.initialConfig.targetNotebookId
    ? [
        {
          id: props.initialConfig.targetNotebookId,
          name: props.initialConfig.targetNotebookName || t('savedNotebook'),
          closed: false,
        },
      ]
    : [],
)
const testing = ref(false)
const discovering = ref(false)
const discoveredInstances = ref<DiscoveredInstance[]>([])
const statusMsg = ref('')
const statusType = ref<'info' | 'success' | 'error'>('info')
// 记录用户当前弹窗会话内是否主动触发过探测
const hasTriggeredDiscovery = ref(false)

let isInitialized = false
let isExternalUpdating = false
let currentAbortController: AbortController | null = null
/** 组件卸载标志：卸载后的异步续体（探测/连接测试）不得再改写表单或触发保存 */
let isUnmounted = false

/** 自动保存防抖间隔：逐键输入不再逐字符写盘与污染插件运行时配置 */
const AUTO_SAVE_DEBOUNCE_MS = 300
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null

const cancelPendingSave = () => {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer)
    autoSaveTimer = null
  }
}

const doEmitSave = () => {
  autoSaveTimer = null
  if (!isInitialized || isExternalUpdating || isUnmounted) return
  if (form.targetNotebookId && notebooks.value.length > 0) {
    const matched = notebooks.value.find((nb) => nb.id === form.targetNotebookId)
    if (matched) {
      form.targetNotebookName = matched.name
    }
  }
  emit('change', { ...form })
}

// 触发自动保存（防抖）
const emitAutoSave = () => {
  if (!isInitialized || isExternalUpdating || isUnmounted) return
  cancelPendingSave()
  autoSaveTimer = setTimeout(doEmitSave, AUTO_SAVE_DEBOUNCE_MS)
}

// 立即落盘挂起的防抖保存（弹窗关闭前调用，避免输入改动丢失）
const flushPendingSave = () => {
  if (autoSaveTimer) {
    cancelPendingSave()
    doEmitSave()
  }
}

// 监听配置表单变动，实现自动保存
watch(
  form,
  () => {
    emitAutoSave()
  },
  { deep: true },
)

// 将拉取到的笔记本列表应用至表单：更新选项列表并同步名称。
// 原选中项不在列表中时保留原选择并返回 kept（由调用方提示重新选择），
// 仅在原选中为空时自动选中第一个——避免仅因"测试连接"就静默改写
// 用户已配置的目标笔记本
const applyNotebookList = (list: TargetNotebook[]): 'synced' | 'kept' | 'selected-first' => {
  notebooks.value = list
  if (list.length === 0) return 'kept'
  const matched = list.find((item) => item.id === form.targetNotebookId)
  if (matched) {
    form.targetNotebookName = matched.name
    return 'synced'
  }
  if (!form.targetNotebookId) {
    form.targetNotebookId = list[0].id
    form.targetNotebookName = list[0].name
    return 'selected-first'
  }
  return 'kept'
}

// 测试连接并刷新笔记本列表
const testAndFetchNotebooks = async () => {
  if (isUnmounted || testing.value) return
  testing.value = true
  statusMsg.value = t('statusConnecting')
  statusType.value = 'info'

  try {
    const list = await TransportService.fetchTargetNotebooks(form.targetUrl, form.apiToken)
    if (isUnmounted) return
    if (list.length > 0) {
      const applyResult = applyNotebookList(list)
      if (applyResult === 'kept') {
        statusMsg.value = t('statusConnectedKept', { count: list.length })
        statusType.value = 'info'
      } else {
        statusMsg.value = t('statusConnected', { count: list.length })
        statusType.value = 'success'
      }
    } else {
      statusMsg.value = t('statusConnectedNoNotebook')
      statusType.value = 'error'
    }
  } catch (err: any) {
    // 智能容错：若目标实例未开启鉴权却因携带了旧 Token 导致 401，自动清除残留 Token 并自动重试一次
    if (form.apiToken && isStaleTokenError(err)) {
      form.apiToken = ''
      try {
        const retryList = await TransportService.fetchTargetNotebooks(form.targetUrl, '')
        if (isUnmounted) return
        if (retryList.length === 0) {
          // 重试连接成功但无打开笔记本：如实提示，避免落入下方"连接失败"误报
          statusMsg.value = t('statusStaleTokenNoNotebook')
          statusType.value = 'error'
          return
        }
        const applyResult = applyNotebookList(retryList)
        if (applyResult === 'kept') {
          statusMsg.value = t('statusStaleTokenKept', { count: retryList.length })
          statusType.value = 'info'
        } else {
          statusMsg.value = t('statusStaleTokenConnected', { count: retryList.length })
          statusType.value = 'success'
        }
        return
      } catch {
        // 重试失败则继续抛出原始错误
      }
    }

    statusMsg.value = t('statusConnectFailed', { error: err.message || err })
    statusType.value = 'error'
  } finally {
    testing.value = false
    emitAutoSave()
  }
}

// 用户手动选择某个探测到的实例作为发送目标
const selectTargetInstance = async (item: DiscoveredInstance) => {
  form.targetUrl = item.url
  if (item.needToken && !form.apiToken) {
    statusMsg.value = t('statusNeedToken', { url: item.url })
    statusType.value = 'info'
  } else {
    statusMsg.value = t('statusSelectedFetching', {
      url: item.url,
      version: item.version ? ` (v${item.version})` : '',
    })
    statusType.value = 'info'
    await testAndFetchNotebooks()
  }
  emitAutoSave()
}

// 触发自动探测局域网/本机思源实例
const triggerDiscovery = async () => {
  if (discovering.value || isUnmounted) return
  if (currentAbortController) {
    currentAbortController.abort()
  }
  currentAbortController = new AbortController()

  discovering.value = true
  hasTriggeredDiscovery.value = true
  statusMsg.value = t('statusDiscovering')
  statusType.value = 'info'
  discoveredInstances.value = []

  try {
    const list = await TransportService.autoDiscoverInstances(
      currentAbortController.signal,
      (item) => {
        // 实时追加新发现的实例
        if (!discoveredInstances.value.some((inst) => inst.url === item.url)) {
          discoveredInstances.value.push(item)
          // 仅在尚未选定 targetUrl 时自动选定首个发现项，不覆盖用户已配置的地址
          if (!form.targetUrl) {
            form.targetUrl = item.url
          }
        }
      },
      form.targetUrl,
    )

    // 弹窗在探测期间被关闭：终止续体，不再改写表单/触发保存
    if (isUnmounted) return

    discoveredInstances.value = list

    if (list.length === 0) {
      statusMsg.value = t('statusDiscoverNone')
      statusType.value = 'error'
    } else if (list.length === 1) {
      const target = list[0]
      form.targetUrl = target.url
      statusMsg.value = t('statusDiscoverSingle', {
        url: target.url,
        version: target.version ? ` (v${target.version})` : '',
      })
      statusType.value = 'success'

      if (target.needToken && !form.apiToken) {
        statusMsg.value = t('statusDiscoverSingleNeedToken', { url: target.url })
        statusType.value = 'info'
      } else {
        await testAndFetchNotebooks()
      }
    } else {
      // 探测到多个实例
      statusMsg.value = t('statusDiscoverMultiple', { count: list.length })
      statusType.value = 'info'

      // 若当前已选的目标地址在发现列表中，保持并测试刷新笔记本
      const currentMatched = list.find((it) => it.url === form.targetUrl)
      if (currentMatched) {
        if (!currentMatched.needToken || form.apiToken) {
          await testAndFetchNotebooks()
        }
      } else {
        // 否则默认选中第 1 个并拉取笔记本
        await selectTargetInstance(list[0])
      }
    }
  } catch (err: any) {
    if (err.name !== 'AbortError') {
      statusMsg.value = t('statusDiscoverError', { error: err.message || err })
      statusType.value = 'error'
    }
  } finally {
    discovering.value = false
    emitAutoSave()
  }
}

// 自动探测开关状态改变事件
const handleAutoDetectToggle = async () => {
  if (form.autoDetect) {
    await triggerDiscovery()
  } else {
    if (currentAbortController) {
      currentAbortController.abort()
    }
    discovering.value = false
    discoveredInstances.value = []
  }
}

onMounted(() => {
  // 打开设置页时，默认保持上一次的配置，不重新发起探测
  isInitialized = true
  try {
    const plugin = getPlugin() as any
    if (plugin) {
      plugin.onConfigUpdated = (newConfig: TargetInstanceConfig) => {
        // 取消挂起的防抖保存，避免外部回写触发多余的保存循环
        cancelPendingSave()
        isExternalUpdating = true
        Object.assign(form, newConfig)
        if (newConfig.targetNotebookId && !notebooks.value.some((nb) => nb.id === newConfig.targetNotebookId)) {
          notebooks.value.push({
            id: newConfig.targetNotebookId,
            name: newConfig.targetNotebookName || t('savedNotebook'),
            closed: false,
          })
        }
        setTimeout(() => {
          isExternalUpdating = false
        }, 50)
      }
    }
  } catch (e) {
    console.warn('绑定设置页配置监听异常:', e)
  }
})

onBeforeUnmount(() => {
  // 先解绑外部配置监听（避免 flush 触发的外部回写），再落盘挂起的防抖保存
  try {
    const plugin = getPlugin() as any
    if (plugin && plugin.onConfigUpdated) {
      plugin.onConfigUpdated = undefined
    }
  } catch {}
  flushPendingSave()
  isUnmounted = true
  if (currentAbortController) {
    currentAbortController.abort()
  }
})
</script>

<style scoped lang="scss">
.setting-container {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.setting-content-body {
  padding: 16px 20px;
  overflow-y: auto;
  max-height: calc(85vh - 80px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
}

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.setting-row--center {
  align-items: center;
}

.setting-label-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;

  &--top {
    padding-top: 4px;
  }
}

.setting-title {
  font-weight: 500;
  color: var(--b3-theme-on-surface);
}

.target-url-wrapper {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;

  .url-input-row {
    display: flex;
    align-items: center;
    gap: 8px;

    .url-input {
      width: 200px;

      &.is-disabled,
      &:disabled {
        opacity: 0.7;
        cursor: not-allowed;
        background-color: var(--b3-theme-surface-lighter);
      }
    }

    .auto-detect-inline {
      display: flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      user-select: none;
      margin: 0;

      .switch-label {
        font-size: 12px;
        color: var(--b3-theme-on-surface);
        white-space: nowrap;
      }
    }
  }
}

.quick-ports {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--b3-theme-on-surface-light);

  .quick-label {
    max-width: 250px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .quick-btn {
    padding: 1px 6px;
    font-size: 11px;
    height: 20px;
    line-height: 18px;
    cursor: pointer;
  }
}

.path-selection {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;

  .path-input-group {
    display: flex;
    align-items: center;
    gap: 6px;

    .notebook-select {
      width: 125px;
    }

    .path-input {
      width: 135px;
    }
  }

  .test-btn {
    height: 28px;
    padding: 0 10px;
    font-size: 12px;
    cursor: pointer;
  }
}

.status-bar {
  font-size: 12px;
  padding: 8px 12px;
  border-radius: 4px;
  margin: 4px 0;

  &.info {
    background-color: var(--b3-theme-surface);
    color: var(--b3-theme-primary);
    border: 1px solid var(--b3-theme-surface-lighter);
  }
  &.success {
    background-color: var(--b3-card-success-background, rgba(40, 167, 69, 0.12));
    color: var(--b3-card-success-color, var(--b3-theme-on-surface));
  }
  &.error {
    background-color: var(--b3-card-error-background, rgba(220, 53, 69, 0.12));
    color: var(--b3-card-error-color, var(--b3-theme-on-surface));
  }
}
</style>
