<template>
  <div class="av-conflict-dialog">
    <div class="av-conflict-header">
      <div class="av-conflict-intro">
        检测到目标实例中已存在
        <strong>{{ conflicts.length }}</strong>
        个可能重复的数据库，请选择处理方式。
      </div>
      <div class="av-conflict-hint">
        选择「覆盖」时，插件会先在目标实例本地插件目录自动备份原有数据库，再执行更新。
      </div>
      <div
        v-if="conflicts.length > 1"
        class="av-batch-actions"
      >
        <span class="av-batch-label">快捷操作：</span>
        <button
          type="button"
          class="b3-button b3-button--outline av-batch-btn"
          :disabled="allEncryptedRestricted"
          @click="applyAll('overwrite')"
        >
          全部覆盖
        </button>
        <button
          type="button"
          class="b3-button b3-button--outline av-batch-btn"
          @click="applyAll('copy')"
        >
          全部复制发送
        </button>
      </div>
    </div>

    <div class="av-conflict-list">
      <div
        v-for="conflict in conflicts"
        :key="conflict.sourceAvId"
        class="av-conflict-card"
      >
        <div class="av-card-top">
          <div class="av-card-title-row">
            <span class="av-card-title">
              {{ conflict.source.name || '未命名数据库' }}
            </span>
            <span
              class="av-badge"
              :class="`av-badge--${getActiveCandidate(conflict).matchReason}`"
            >
              {{ formatMatchReason(getActiveCandidate(conflict).matchReason) }}
            </span>
            <span
              v-if="!conflict.isDirect"
              class="av-badge av-badge--relation"
            >
              关联数据库
            </span>
          </div>

          <div
            v-if="conflict.candidates.length > 1"
            class="av-candidate-selector"
          >
            <label class="av-candidate-label">目标候选：</label>
            <select
              class="b3-select"
              :value="getSelectedTargetId(conflict)"
              @change="onTargetSelect(conflict, $event)"
            >
              <option
                v-for="cand in conflict.candidates"
                :key="cand.target.id"
                :value="cand.target.id"
              >
                {{ cand.target.name || '未命名' }} ({{ cand.target.hPath || cand.target.id.slice(0, 8) }})
              </option>
            </select>
          </div>
        </div>

        <table class="av-compare-table">
          <thead>
            <tr>
              <th>对比项</th>
              <th>源端（本次发送）</th>
              <th>目标端（已有）</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>数据库 ID</td>
              <td class="av-mono">
                {{ conflict.source.id }}
              </td>
              <td class="av-mono">
                {{ getActiveCandidate(conflict).target.id }}
              </td>
            </tr>
            <tr>
              <td>所在位置</td>
              <td>当前待发送文档</td>
              <td>{{ getActiveCandidate(conflict).target.hPath || '未知位置' }}</td>
            </tr>
            <tr>
              <td>字段（列）数</td>
              <td>{{ conflict.source.fields.length }}</td>
              <td>{{ getActiveCandidate(conflict).target.fields.length }}</td>
            </tr>
            <tr>
              <td>记录（行）数</td>
              <td>{{ conflict.source.rowCount }}</td>
              <td>
                {{ getActiveCandidate(conflict).target.rowCount }}
                <span
                  v-if="getActiveCandidate(conflict).diff.rowCountDelta !== 0"
                  class="av-delta"
                >
                  ({{ formatDelta(getActiveCandidate(conflict).diff.rowCountDelta) }})
                </span>
              </td>
            </tr>
            <tr>
              <td>视图</td>
              <td>{{ formatViews(conflict.source.views) }}</td>
              <td>{{ formatViews(getActiveCandidate(conflict).target.views) }}</td>
            </tr>
          </tbody>
        </table>

        <div
          v-if="hasFieldDiff(getActiveCandidate(conflict))"
          class="av-diff-tags"
        >
          <span
            v-for="name in getActiveCandidate(conflict).diff.addedFields"
            :key="`add-${name}`"
            class="av-diff-tag av-diff-tag--add"
          >
            + 新增字段：{{ name }}
          </span>
          <span
            v-for="name in getActiveCandidate(conflict).diff.removedFields"
            :key="`rm-${name}`"
            class="av-diff-tag av-diff-tag--remove"
          >
            - 目标独有：{{ name }}
          </span>
          <span
            v-for="chg in getActiveCandidate(conflict).diff.changedFields"
            :key="`chg-${chg.name}`"
            class="av-diff-tag av-diff-tag--change"
          >
            ~ 类型变更：{{ chg.name }}（{{ formatFieldType(chg.targetType) }} → {{ formatFieldType(chg.sourceType) }}）
          </span>
        </div>

        <div
          v-if="conflict.encryptedRestricted"
          class="av-warning-bar"
        >
          检测到加密笔记本限制，暂不支持直接覆盖，仅支持「复制数据库发送」或「取消发送」。
        </div>
        <div
          v-else-if="(getActiveCandidate(conflict).target.refBlockCount || 0) > 1"
          class="av-info-bar"
        >
          目标端有 {{ getActiveCandidate(conflict).target.refBlockCount }} 处视图引用该数据库，选择覆盖将同步影响全部镜像视图。
        </div>

        <div
          v-if="conflicts.length > 1"
          class="av-action-radios"
        >
          <label
            class="av-radio-option"
            :class="{ 'is-disabled': conflict.encryptedRestricted }"
          >
            <input
              type="radio"
              :name="`av-action-${conflict.sourceAvId}`"
              value="overwrite"
              :disabled="conflict.encryptedRestricted"
              :checked="getAction(conflict) === 'overwrite'"
              @change="setAction(conflict, 'overwrite')"
            />
            <span>覆盖目标数据库</span>
          </label>
          <label class="av-radio-option">
            <input
              type="radio"
              :name="`av-action-${conflict.sourceAvId}`"
              value="copy"
              :checked="getAction(conflict) === 'copy'"
              @change="setAction(conflict, 'copy')"
            />
            <span>复制数据库发送</span>
          </label>
        </div>
      </div>
    </div>

    <div class="av-conflict-footer">
      <button
        type="button"
        class="b3-button b3-button--cancel"
        @click="handleCancel"
      >
        取消发送
      </button>

      <template v-if="conflicts.length === 1">
        <button
          type="button"
          class="b3-button b3-button--outline"
          @click="handleSingleAction('copy')"
        >
          复制数据库发送
        </button>
        <button
          type="button"
          class="b3-button b3-button--text"
          :disabled="conflicts[0].encryptedRestricted"
          @click="handleSingleAction('overwrite')"
        >
          覆盖并发送
        </button>
      </template>

      <button
        v-else
        type="button"
        class="b3-button b3-button--text"
        @click="handleConfirm"
      >
        确认发送
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type {
  AttributeViewAction,
  AttributeViewCandidate,
  AttributeViewConflict,
  AttributeViewMatchReason,
  AttributeViewResolutionMap,
  AttributeViewViewSummary,
} from '@/types/attributeView'
import {
  computed,
  reactive,
} from 'vue'
import {
  AV_FIELD_TYPE_LABELS,
  AV_LAYOUT_LABELS,
} from '@/services/attributeViewService'

const props = defineProps<{
  conflicts: AttributeViewConflict[]
  onConfirm: (resolutions: AttributeViewResolutionMap) => void
  onCancel: () => void
}>()

const selections = reactive<AttributeViewResolutionMap>({})
for (const conflict of props.conflicts) {
  const firstCandidate = conflict.candidates[0]
  selections[conflict.sourceAvId] = {
    action: conflict.encryptedRestricted ? 'copy' : 'copy',
    targetAvId: firstCandidate?.target.id,
  }
}

const allEncryptedRestricted = computed(() =>
  props.conflicts.every((c) => c.encryptedRestricted),
)

function getSelectedTargetId(conflict: AttributeViewConflict): string {
  return selections[conflict.sourceAvId]?.targetAvId || conflict.candidates[0]?.target.id || ''
}

function getActiveCandidate(conflict: AttributeViewConflict): AttributeViewCandidate {
  const targetId = getSelectedTargetId(conflict)
  return conflict.candidates.find((c) => c.target.id === targetId) || conflict.candidates[0]
}

function getAction(conflict: AttributeViewConflict): AttributeViewAction {
  return selections[conflict.sourceAvId]?.action || 'copy'
}

function setAction(conflict: AttributeViewConflict, action: AttributeViewAction): void {
  if (action === 'overwrite' && conflict.encryptedRestricted) return
  selections[conflict.sourceAvId] = {
    action,
    targetAvId: getSelectedTargetId(conflict),
  }
}

function onTargetSelect(conflict: AttributeViewConflict, event: Event): void {
  const val = (event.target as HTMLSelectElement).value
  selections[conflict.sourceAvId] = {
    action: getAction(conflict),
    targetAvId: val,
  }
}

function applyAll(action: AttributeViewAction): void {
  for (const conflict of props.conflicts) {
    if (action === 'overwrite' && conflict.encryptedRestricted) continue
    setAction(conflict, action)
  }
}

function formatMatchReason(reason: AttributeViewMatchReason): string {
  if (reason === 'id_and_name') return 'ID 与名称相同'
  if (reason === 'id') return 'ID 相同'
  return '名称相同'
}

function formatFieldType(type: string): string {
  return AV_FIELD_TYPE_LABELS[type] || type || '未知'
}

function formatViews(views: AttributeViewViewSummary[]): string {
  if (!views.length) return '0 个'
  const labels = views.map((v) => AV_LAYOUT_LABELS[v.type] || v.type || '视图')
  return `${views.length} 个（${labels.join('、')}）`
}

function formatDelta(delta: number): string {
  return delta > 0 ? `源端多 ${delta} 行` : `源端少 ${Math.abs(delta)} 行`
}

function hasFieldDiff(candidate: AttributeViewCandidate): boolean {
  const {
    addedFields,
    removedFields,
    changedFields,
  } = candidate.diff
  return addedFields.length > 0 || removedFields.length > 0 || changedFields.length > 0
}

function buildResult(): AttributeViewResolutionMap {
  const result: AttributeViewResolutionMap = {}
  for (const conflict of props.conflicts) {
    const sel = selections[conflict.sourceAvId]
    result[conflict.sourceAvId] = {
      action: sel?.action || 'copy',
      targetAvId: sel?.targetAvId || conflict.candidates[0]?.target.id,
    }
  }
  return result
}

function handleSingleAction(action: AttributeViewAction): void {
  const conflict = props.conflicts[0]
  if (!conflict) return
  if (action === 'overwrite' && conflict.encryptedRestricted) return
  props.onConfirm({
    [conflict.sourceAvId]: {
      action,
      targetAvId: getSelectedTargetId(conflict),
    },
  })
}

function handleConfirm(): void {
  props.onConfirm(buildResult())
}

function handleCancel(): void {
  props.onCancel()
}
</script>

<style scoped lang="scss">
.av-conflict-dialog {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px 16px;
  color: var(--b3-theme-on-background);
  font-family: var(--b3-font-family);
}

.av-conflict-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.av-conflict-intro {
  font-size: 14px;
  line-height: 1.5;
}

.av-conflict-hint {
  font-size: 12px;
  color: var(--b3-theme-on-surface);
  opacity: 0.85;
}

.av-batch-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.av-batch-label {
  font-size: 12px;
  color: var(--b3-theme-on-surface);
}

.av-batch-btn {
  padding: 2px 10px;
  font-size: 12px;
}

.av-conflict-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 55vh;
  overflow-y: auto;
  padding-right: 2px;
}

.av-conflict-card {
  border: 1px solid var(--b3-border-color);
  border-radius: 6px;
  padding: 10px 12px;
  background: var(--b3-theme-surface);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.av-card-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.av-card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.av-card-title {
  font-weight: 600;
  font-size: 14px;
}

.av-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
  background: var(--b3-theme-background-light);
  color: var(--b3-theme-on-surface);
}

.av-badge--id_and_name,
.av-badge--id {
  background: var(--b3-card-warning-background, rgba(245, 158, 11, 0.16));
  color: var(--b3-card-warning-color, #b45309);
}

.av-badge--relation {
  background: var(--b3-card-info-background, rgba(59, 130, 246, 0.14));
  color: var(--b3-card-info-color, #1d4ed8);
}

.av-candidate-selector {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.av-candidate-label {
  color: var(--b3-theme-on-surface);
}

.av-compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.av-compare-table th,
.av-compare-table td {
  border: 1px solid var(--b3-border-color);
  padding: 5px 8px;
  text-align: left;
  word-break: break-all;
}

.av-compare-table th {
  background: var(--b3-theme-background-light);
  font-weight: 500;
}

.av-mono {
  font-family: var(--b3-font-family-code);
  font-size: 11px;
}

.av-delta {
  color: var(--b3-theme-on-surface);
  opacity: 0.85;
  margin-left: 4px;
}

.av-diff-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.av-diff-tag {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
}

.av-diff-tag--add {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.av-diff-tag--remove {
  background: rgba(239, 68, 68, 0.12);
  color: #b91c1c;
}

.av-diff-tag--change {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}

.av-info-bar,
.av-warning-bar {
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 4px;
  line-height: 1.4;
}

.av-info-bar {
  background: var(--b3-card-info-background, rgba(59, 130, 246, 0.1));
  color: var(--b3-card-info-color, var(--b3-theme-on-surface));
}

.av-warning-bar {
  background: var(--b3-card-warning-background, rgba(245, 158, 11, 0.14));
  color: var(--b3-card-warning-color, #b45309);
}

.av-action-radios {
  display: flex;
  gap: 16px;
  padding-top: 4px;
  font-size: 13px;
}

.av-radio-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.av-radio-option.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.av-conflict-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--b3-border-color);
}
</style>
