<template>
  <div class="setting-container">
    <div class="setting-content-body">
      <div class="setting-group">
        <!-- 实例名称 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">实例名称</span>
            <div class="b3-label__text">自定义目标实例显示名称</div>
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.targetName"
            type="text"
            class="b3-text-field fn__flex-center"
            placeholder="目标实例"
            style="width: 260px;"
          />
        </label>

        <!-- 目标实例地址 -->
        <div class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">目标实例地址</span>
            <div class="b3-label__text">
              {{ form.autoDetect ? '已开启自动探测，可从发现的实例中选择发送目标' : '目标思源实例监听的 HTTP 地址' }}
            </div>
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
              <label class="auto-detect-inline" title="开启后自动探测局域网或本机思源实例">
                <input
                  v-model="form.autoDetect"
                  type="checkbox"
                  class="b3-switch fn__flex-center"
                  @change="handleAutoDetectToggle"
                />
                <span class="switch-label">自动探测</span>
              </label>
            </div>

            <!-- 未开启自动探测：展示快速端口填充 -->
            <div v-if="!form.autoDetect" class="quick-ports">
              <span class="quick-label">快速填充:</span>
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
            <div v-else class="discovery-status-bar">
              <div class="discovery-status-info">
                <span v-if="discovering" class="quick-label">🔍 正在探测实例...</span>
                <span v-else-if="!hasTriggeredDiscovery" class="quick-label">
                  {{ form.targetUrl ? `当前目标: ${form.targetUrl}` : '请点击重新探测' }}
                </span>
                <span v-else-if="discoveredInstances.length === 0" class="quick-label">未探测到可用实例</span>
                <span v-else-if="discoveredInstances.length === 1" class="quick-label">
                  已自动选定: {{ discoveredInstances[0].url }}{{ discoveredInstances[0].version ? ` (v${discoveredInstances[0].version})` : '' }}
                </span>
                <span v-else class="quick-label">
                  已发现 {{ discoveredInstances.length }} 个可用实例
                </span>
              </div>

              <button
                type="button"
                class="b3-button discovery-btn"
                :class="{ 'is-discovering': discovering }"
                :disabled="discovering"
                title="重新扫描局域网及本机可用的思源实例"
                @click="triggerDiscovery"
              >
                <svg
                  class="discovery-btn-icon"
                  viewBox="0 0 16 16"
                  width="13"
                  height="13"
                  fill="currentColor"
                >
                  <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z"/>
                  <path fill-rule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z"/>
                </svg>
                <span>{{ discovering ? '探测中...' : '重新探测' }}</span>
              </button>
            </div>

            <!-- 探测到多个实例时：展示候选列表让用户选择发送目标 -->
            <div
              v-if="form.autoDetect && discoveredInstances.length > 1"
              class="multi-instance-box"
            >
              <div class="box-header">
                🎯 探测到多个实例，请选择发送目标：
              </div>
              <div class="instance-list">
                <div
                  v-for="item in discoveredInstances"
                  :key="item.url"
                  class="instance-item"
                  :class="{ 'is-selected': form.targetUrl === item.url }"
                  @click="selectTargetInstance(item)"
                >
                  <input
                    type="radio"
                    :checked="form.targetUrl === item.url"
                    name="targetInstanceRadio"
                    class="b3-radio"
                  />
                  <span class="item-url">{{ item.url }}</span>
                  <span class="badge" :class="item.isLocal ? 'badge-local' : 'badge-lan'">
                    {{ item.isLocal ? '本机' : '局域网' }}
                  </span>
                  <span v-if="item.version" class="badge badge-version">v{{ item.version }}</span>
                  <span v-if="item.needToken" class="badge badge-token">需Token</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- API Token -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">API Token（选填）</span>
            <div class="b3-label__text">若目标实例开启了 API 鉴权，请填写其“设置 -> 鉴权 -> API Token”</div>
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.apiToken"
            type="password"
            class="b3-text-field fn__flex-center"
            placeholder="留空表示无鉴权"
            style="width: 260px;"
          />
        </label>

        <!-- 目标路径：笔记本选择与保存路径输入 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">目标路径</span>
            <div class="b3-label__text">传送文档的目标笔记本及保存路径（如：/接收目录，若路径不存在将自动按层级创建）</div>
          </div>
          <span class="fn__space"></span>
          <div class="path-selection">
            <div class="path-input-group">
              <select
                v-model="form.targetNotebookId"
                class="b3-select fn__flex-center notebook-select"
              >
                <option value="" disabled>选择笔记本</option>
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
                placeholder="如: /接收目录"
              />
            </div>
            <button
              type="button"
              class="b3-button b3-button--outline test-btn"
              :disabled="testing"
              @click="testAndFetchNotebooks"
            >
              {{ testing ? '连接中...' : '测试连接并刷新列表' }}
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
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">传送后自动刷新文件树</span>
            <div class="b3-label__text">传送完毕后自动触发目标实例的文件树重载</div>
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.autoReloadTree"
            type="checkbox"
            class="b3-switch fn__flex-center"
          />
        </label>

        <!-- 选项开关：目标端推送气泡 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">目标实例弹出接收提示</span>
            <div class="b3-label__text">传送完毕后在目标实例弹出已接收文档的通知气泡</div>
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.remoteNotify"
            type="checkbox"
            class="b3-switch fn__flex-center"
          />
        </label>

        <!-- 底部自动保存提醒 -->
        <div class="auto-save-tip">
          <span>💡 修改配置后将自动保存</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { getPlugin } from '@/main'
import { isStaleTokenError, TransportService } from '@/services/transportService'
import type { DiscoveredInstance, TargetInstanceConfig, TargetNotebook } from '@/types/transport'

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
          name: props.initialConfig.targetNotebookName || '已保存笔记本',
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
    const matched = notebooks.value.find(nb => nb.id === form.targetNotebookId)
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
  const matched = list.find(item => item.id === form.targetNotebookId)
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
  statusMsg.value = '正在连接目标实例...'
  statusType.value = 'info'

  try {
    const list = await TransportService.fetchTargetNotebooks(form.targetUrl, form.apiToken)
    if (isUnmounted) return
    if (list.length > 0) {
      const applyResult = applyNotebookList(list)
      if (applyResult === 'kept') {
        statusMsg.value = `✓ 连接成功！已检测到 ${list.length} 个可用笔记本，但未找到原选中的笔记本，请重新选择目标笔记本`
        statusType.value = 'info'
      } else {
        statusMsg.value = `✓ 连接成功！已检测到 ${list.length} 个可用笔记本`
        statusType.value = 'success'
      }
    } else {
      statusMsg.value = '⚠️ 连接成功，但目标实例中没有打开的笔记本'
      statusType.value = 'error'
    }
  } catch (err: any) {
    // 智能容错：若目标实例未开启鉴权却因携带了旧 Token 导致 401，自动清除残留 Token 并自动重试一次
    if (form.apiToken && isStaleTokenError(err)) {
      form.apiToken = ''
      try {
        const retryList = await TransportService.fetchTargetNotebooks(form.targetUrl, '')
        if (isUnmounted) return
        if (retryList.length > 0) {
          const applyResult = applyNotebookList(retryList)
          if (applyResult === 'kept') {
            statusMsg.value = `✓ 连接成功（已自动清除不匹配的 API Token）！已检测到 ${retryList.length} 个可用笔记本，但未找到原选中的笔记本，请重新选择目标笔记本`
            statusType.value = 'info'
          } else {
            statusMsg.value = `✓ 连接成功！已检测到 ${retryList.length} 个可用笔记本（已自动清除不匹配的 API Token）`
            statusType.value = 'success'
          }
          return
        }
      } catch {
        // 重试失败则继续抛出原始错误
      }
    }

    statusMsg.value = `✗ 连接失败: ${err.message || err}`
    statusType.value = 'error'
  } finally {
    testing.value = false
    emitAutoSave()
  }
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
  statusMsg.value = '正在自动探测局域网与本机思源实例...'
  statusType.value = 'info'
  discoveredInstances.value = []

  try {
    const list = await TransportService.autoDiscoverInstances(
      currentAbortController.signal,
      (item) => {
        // 实时追加新发现的实例
        if (!discoveredInstances.value.some(inst => inst.url === item.url)) {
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
      statusMsg.value = '⚠️ 未在局域网内探测到其他运行中的思源实例，请确认目标实例已启动'
      statusType.value = 'error'
    } else if (list.length === 1) {
      const target = list[0]
      form.targetUrl = target.url
      statusMsg.value = `✓ 已自动发现思源实例: ${target.url}${target.version ? ` (v${target.version})` : ''}`
      statusType.value = 'success'

      if (target.needToken && !form.apiToken) {
        statusMsg.value = `⚠️ 已发现实例 (${target.url})，对方开启了 API 鉴权，请在下方填写 Token`
        statusType.value = 'info'
      } else {
        await testAndFetchNotebooks()
      }
    } else {
      // 探测到多个实例
      statusMsg.value = `✓ 探测到 ${list.length} 个可用思源实例，请在上方选择发送目标`
      statusType.value = 'info'

      // 若当前已选的目标地址在发现列表中，保持并测试刷新笔记本
      const currentMatched = list.find(it => it.url === form.targetUrl)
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
      statusMsg.value = `探测出错: ${err.message || err}`
      statusType.value = 'error'
    }
  } finally {
    discovering.value = false
    emitAutoSave()
  }
}

// 用户手动选择某个探测到的实例作为发送目标
const selectTargetInstance = async (item: DiscoveredInstance) => {
  form.targetUrl = item.url
  if (item.needToken && !form.apiToken) {
    statusMsg.value = `⚠️ 目标实例 (${item.url}) 开启了 API 鉴权，请在下方填写 Token`
    statusType.value = 'info'
  } else {
    statusMsg.value = `✓ 已选择目标实例: ${item.url}${item.version ? ` (v${item.version})` : ''}，正在拉取笔记本...`
    statusType.value = 'info'
    await testAndFetchNotebooks()
  }
  emitAutoSave()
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
        if (newConfig.targetNotebookId && !notebooks.value.some(nb => nb.id === newConfig.targetNotebookId)) {
          notebooks.value.push({
            id: newConfig.targetNotebookId,
            name: newConfig.targetNotebookName || '已保存笔记本',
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

.discovery-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  max-width: 320px;
  gap: 8px;
  box-sizing: border-box;

  .discovery-status-info {
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;

    .quick-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      color: var(--b3-theme-on-surface);
    }
  }

  .discovery-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    border-radius: 4px;
    cursor: pointer;
    background-color: var(--b3-theme-primary);
    color: var(--b3-theme-on-primary);
    border: 1px solid var(--b3-theme-primary);
    transition: all 0.15s ease-in-out;
    flex-shrink: 0;

    &:hover:not(:disabled) {
      opacity: 0.9;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.15);
      transform: translateY(-1px);
    }

    &:active:not(:disabled) {
      transform: translateY(0);
    }

    &:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .discovery-btn-icon {
      flex-shrink: 0;
    }

    &.is-discovering .discovery-btn-icon {
      animation: sy-spin 1s linear infinite;
    }
  }
}

@keyframes sy-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.multi-instance-box {
  width: 100%;
  max-width: 320px;
  margin-top: 4px;
  padding: 8px;
  background-color: var(--b3-theme-surface);
  border: 1px solid var(--b3-theme-surface-lighter);
  border-radius: 4px;
  box-sizing: border-box;

  .box-header {
    font-size: 12px;
    font-weight: 500;
    color: var(--b3-theme-primary);
    margin-bottom: 6px;
    text-align: left;
  }

  .instance-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 130px;
    overflow-y: auto;
  }

  .instance-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border-radius: 4px;
    font-size: 12px;
    cursor: pointer;
    background-color: var(--b3-theme-background);
    border: 1px solid transparent;
    transition: all 0.15s ease;

    &:hover {
      background-color: var(--b3-theme-surface-lighter);
    }

    &.is-selected {
      border-color: var(--b3-theme-primary);
      background-color: rgba(66, 133, 244, 0.08);
    }

    .b3-radio {
      cursor: pointer;
      margin: 0;
    }

    .item-url {
      flex: 1;
      font-family: var(--b3-font-family-code);
      color: var(--b3-theme-on-surface);
      word-break: break-all;
      text-align: left;
    }

    .badge {
      padding: 1px 4px;
      font-size: 10px;
      border-radius: 3px;
      line-height: 1.2;
      white-space: nowrap;

      &.badge-local {
        background-color: rgba(40, 167, 69, 0.15);
        color: #28a745;
      }

      &.badge-lan {
        background-color: rgba(0, 123, 255, 0.15);
        color: #007bff;
      }

      &.badge-version {
        background-color: var(--b3-theme-surface-lighter);
        color: var(--b3-theme-on-surface-light);
      }

      &.badge-token {
        background-color: rgba(255, 193, 7, 0.2);
        color: #d39e00;
      }
    }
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
    background-color: rgba(40, 167, 69, 0.12);
    color: #28a745;
  }
  &.error {
    background-color: rgba(220, 53, 69, 0.12);
    color: #dc3545;
  }
}

.auto-save-tip {
  display: flex;
  justify-content: flex-end;
  font-size: 12px;
  color: var(--b3-theme-on-surface-light);
  padding-top: 8px;
}
</style>
