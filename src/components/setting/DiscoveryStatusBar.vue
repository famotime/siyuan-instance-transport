<template>
  <div class="discovery-status-bar">
    <div class="discovery-status-info">
      <span
        v-if="discovering"
        class="quick-label"
      >{{ t('discoveryScanning') }}</span>
      <span
        v-else-if="!hasTriggeredDiscovery"
        class="quick-label"
      >
        {{ targetUrl ? t('discoveryCurrentTarget', { url: targetUrl }) : t('discoveryClickToScan') }}
      </span>
      <span
        v-else-if="instances.length === 0"
        class="quick-label"
      >{{ t('discoveryNone') }}</span>
      <span
        v-else-if="instances.length === 1"
        class="quick-label"
      >
        {{ t('discoverySingle', {
          url: instances[0].url, version: instances[0].version ? ` (v${instances[0].version})` : '',
        }) }}
      </span>
      <span
        v-else
        class="quick-label"
      >
        {{ t('discoveryMultiple', { count: instances.length }) }}
      </span>
    </div>

    <button
      type="button"
      class="b3-button discovery-btn"
      :class="{ 'is-discovering': discovering }"
      :disabled="discovering"
      :title="t('discoveryBtnTitle')"
      @click="$emit('refresh')"
    >
      <svg
        class="discovery-btn-icon"
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="currentColor"
      >
        <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z" />
        <path
          fill-rule="evenodd"
          d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z"
        />
      </svg>
      <span>{{ discovering ? t('discoveryBtnLoading') : t('discoveryBtnRefresh') }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import type { DiscoveredInstance } from '@/types/transport'
import { t } from '@/utils/i18n'

defineProps<{
  /** 探测进行中 */
  discovering: boolean
  /** 本次弹窗会话是否已触发过探测 */
  hasTriggeredDiscovery: boolean
  /** 当前已选目标地址（未触发探测时展示） */
  targetUrl: string
  /** 探测发现的实例列表 */
  instances: DiscoveredInstance[]
}>()

defineEmits<{
  (e: 'refresh'): void
}>()
</script>

<style scoped lang="scss">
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
</style>
