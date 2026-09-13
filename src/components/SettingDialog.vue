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

        <!-- 自动探测开关 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">自动探测目标实例</span>
            <div class="b3-label__text">开启后自动搜索局域网或本机的另一个思源实例，无需手动输入地址</div>
          </div>
          <span class="fn__space"></span>
          <input
            v-model="form.autoDetect"
            type="checkbox"
            class="b3-switch fn__flex-center"
            @change="handleAutoDetectToggle"
          />
        </label>

        <!-- 目标实例地址 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">目标实例地址</span>
            <div class="b3-label__text">
              {{ form.autoDetect ? '已开启自动探测，地址由插件自动发现' : '目标思源实例监听的 HTTP 地址' }}
            </div>
          </div>
          <span class="fn__space"></span>
          <div class="input-with-quick">
            <input
              v-model="form.targetUrl"
              type="text"
              class="b3-text-field fn__flex-center"
              :class="{ 'is-disabled': form.autoDetect }"
              :disabled="form.autoDetect"
              placeholder="http://127.0.0.1:6517"
              style="width: 260px;"
            />
            <!-- 非自动探测时展示快速端口填充 -->
            <div v-if="!form.autoDetect" class="quick-ports">
              <span class="quick-label">快速填充:</span>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                @click="form.targetUrl = 'http://127.0.0.1:6517'"
              >
                6517
              </button>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                @click="form.targetUrl = 'http://127.0.0.1:6806'"
              >
                6806
              </button>
            </div>
            <!-- 开启自动探测时展示探测状态与重试按钮 -->
            <div v-else class="quick-ports">
              <span v-if="discovering" class="quick-label">🔍 正在探测...</span>
              <span v-else-if="discoveredVersion" class="quick-label">已发现: {{ discoveredVersion }}</span>
              <button
                type="button"
                class="b3-button b3-button--cancel quick-btn"
                :disabled="discovering"
                @click="triggerDiscovery"
              >
                {{ discovering ? '探测中' : '重新探测' }}
              </button>
            </div>
          </div>
        </label>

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

        <!-- 连通性测试与笔记本拉取 -->
        <label class="fn__flex b3-label">
          <div class="fn__flex-1">
            <span class="setting-title">目标笔记本</span>
            <div class="b3-label__text">传送文档的导入位置</div>
          </div>
          <span class="fn__space"></span>
          <div class="notebook-selection">
            <select
              v-model="form.targetNotebookId"
              class="b3-select fn__flex-center"
              style="width: 260px;"
            >
              <option value="" disabled>请选择目标笔记本</option>
              <option
                v-for="nb in notebooks"
                :key="nb.id"
                :value="nb.id"
              >
                {{ nb.name }}
              </option>
            </select>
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
import type { TargetInstanceConfig, TargetNotebook } from '@/types/transport'
import { TransportService } from '@/services/transportService'

const props = defineProps<{
  initialConfig: TargetInstanceConfig
}>()

const emit = defineEmits<{
  (e: 'change', config: TargetInstanceConfig): void
}>()

const form = reactive<TargetInstanceConfig>({
  ...props.initialConfig,
})

const notebooks = ref<TargetNotebook[]>([])
const testing = ref(false)
const discovering = ref(false)
const discoveredVersion = ref('')
const statusMsg = ref('')
const statusType = ref<'info' | 'success' | 'error'>('info')

let isInitialized = false
let currentAbortController: AbortController | null = null

// 触发自动保存
const emitAutoSave = () => {
  if (!isInitialized) return
  if (form.targetNotebookId && notebooks.value.length > 0) {
    const matched = notebooks.value.find(nb => nb.id === form.targetNotebookId)
    if (matched) {
      form.targetNotebookName = matched.name
    }
  }
  emit('change', { ...form })
}

// 监听配置表单变动，实现自动保存
watch(
  form,
  () => {
    emitAutoSave()
  },
  { deep: true },
)

// 测试连接并刷新笔记本列表
const testAndFetchNotebooks = async () => {
  testing.value = true
  statusMsg.value = '正在连接目标实例...'
  statusType.value = 'info'

  try {
    const list = await TransportService.fetchTargetNotebooks(form.targetUrl, form.apiToken)
    notebooks.value = list
    if (list.length > 0) {
      statusMsg.value = `✓ 连接成功！已检测到 ${list.length} 个可用笔记本`
      statusType.value = 'success'
      // 若当前选择的 ID 不在列表中，默认选中第一个
      if (!list.some(item => item.id === form.targetNotebookId)) {
        form.targetNotebookId = list[0].id
        form.targetNotebookName = list[0].name
      }
    } else {
      statusMsg.value = '⚠️ 连接成功，但目标实例中没有打开的笔记本'
      statusType.value = 'error'
    }
  } catch (err: any) {
    statusMsg.value = `✗ 连接失败: ${err.message || err}`
    statusType.value = 'error'
  } finally {
    testing.value = false
    emitAutoSave()
  }
}

// 触发自动探测局域网/本机思源实例
const triggerDiscovery = async () => {
  if (discovering.value) return
  if (currentAbortController) {
    currentAbortController.abort()
  }
  currentAbortController = new AbortController()

  discovering.value = true
  statusMsg.value = '正在自动探测局域网中的思源实例...'
  statusType.value = 'info'

  try {
    const result = await TransportService.autoDiscoverInstance(currentAbortController.signal)
    if (result) {
      form.targetUrl = result.url
      discoveredVersion.value = result.version ? `v${result.version}` : ''
      statusMsg.value = `✓ 已自动发现思源实例: ${result.url}${result.version ? ` (v${result.version})` : ''}`
      statusType.value = 'success'

      if (result.needToken && !form.apiToken) {
        statusMsg.value = `⚠️ 已发现实例 (${result.url})，对方开启了 API 鉴权，请在下方填写 Token`
        statusType.value = 'info'
      } else {
        // 自动拉取笔记本列表
        await testAndFetchNotebooks()
      }
    } else {
      statusMsg.value = '⚠️ 未在局域网内探测到其他运行中的思源实例，请确认目标实例已启动'
      statusType.value = 'error'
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

// 自动探测开关状态改变事件
const handleAutoDetectToggle = async () => {
  if (form.autoDetect) {
    await triggerDiscovery()
  } else {
    if (currentAbortController) {
      currentAbortController.abort()
    }
    discovering.value = false
  }
}

onMounted(async () => {
  if (form.autoDetect) {
    await triggerDiscovery()
  } else if (form.targetUrl) {
    // 初始加载时如果有缓存配置，尝试拉取一次以确认有效性
    await testAndFetchNotebooks()
  }
  isInitialized = true
})

onBeforeUnmount(() => {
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

.input-with-quick {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;

  input.is-disabled,
  input:disabled {
    opacity: 0.65;
    cursor: not-allowed;
    background-color: var(--b3-theme-surface-lighter);
  }
}

.quick-ports {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--b3-theme-on-surface-light);

  .quick-btn {
    padding: 1px 6px;
    font-size: 11px;
    height: 20px;
    line-height: 18px;
    cursor: pointer;
  }
}

.notebook-selection {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;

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
