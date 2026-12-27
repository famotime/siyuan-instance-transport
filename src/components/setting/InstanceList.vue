<template>
  <div class="multi-instance-box">
    <div class="box-header">
      {{ t('instanceListHeader') }}
    </div>
    <div class="instance-list">
      <div
        v-for="item in instances"
        :key="item.url"
        class="instance-item"
        :class="{ 'is-selected': selectedUrl === item.url }"
        @click="$emit('select', item)"
      >
        <input
          type="radio"
          :checked="selectedUrl === item.url"
          name="targetInstanceRadio"
          class="b3-radio"
        />
        <span class="item-url">{{ item.url }}</span>
        <span
          class="badge"
          :class="item.isLocal ? 'badge-local' : 'badge-lan'"
        >
          {{ item.isLocal ? t('instanceBadgeLocal') : t('instanceBadgeLan') }}
        </span>
        <span
          v-if="item.version"
          class="badge badge-version"
        >v{{ item.version }}</span>
        <span
          v-if="item.needToken"
          class="badge badge-token"
        >{{ t('instanceBadgeToken') }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { DiscoveredInstance } from '@/types/transport'
import { t } from '@/utils/i18n'

defineProps<{
  /** 探测发现的实例列表 */
  instances: DiscoveredInstance[]
  /** 当前选中的目标地址 */
  selectedUrl: string
}>()

defineEmits<{
  (e: 'select', item: DiscoveredInstance): void
}>()
</script>

<style scoped lang="scss">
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
        background-color: var(--b3-card-success-background, rgba(40, 167, 69, 0.15));
        color: var(--b3-card-success-color, var(--b3-theme-on-surface));
      }

      &.badge-lan {
        background-color: var(--b3-card-info-background, rgba(0, 123, 255, 0.15));
        color: var(--b3-card-info-color, var(--b3-theme-on-surface));
      }

      &.badge-version {
        background-color: var(--b3-theme-surface-lighter);
        color: var(--b3-theme-on-surface-light);
      }

      &.badge-token {
        background-color: var(--b3-card-warning-background, rgba(255, 193, 7, 0.2));
        color: var(--b3-card-warning-color, var(--b3-theme-on-surface));
      }
    }
  }
}
</style>
