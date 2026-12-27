<template>
  <div class="av-conflict-dialog">
    <div class="av-conflict-header">
      <div class="av-conflict-intro">
        {{ t('avConflictIntroBefore') }}
        <strong>{{ conflicts.length }}</strong>
        {{ t('avConflictIntroAfter') }}
      </div>
      <div class="av-conflict-hint">
        {{ t('avConflictHint') }}
      </div>
      <div
        v-if="conflicts.length > 1"
        class="av-batch-actions"
      >
        <span class="av-batch-label">{{ t('avBatchLabel') }}</span>
        <button
          type="button"
          class="b3-button b3-button--outline av-batch-btn"
          :disabled="allEncryptedRestricted"
          @click="applyAll('overwrite')"
        >
          {{ t('avBatchOverwrite') }}
        </button>
        <button
          type="button"
          class="b3-button b3-button--outline av-batch-btn"
          @click="applyAll('copy')"
        >
          {{ t('avBatchCopy') }}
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
              {{ conflict.source.name || t('avUntitledDb') }}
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
              {{ t('avRelationBadge') }}
            </span>
          </div>

          <div
            v-if="conflict.candidates.length > 1"
            class="av-candidate-selector"
          >
            <label class="av-candidate-label">{{ t('avTargetCandidate') }}</label>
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
                {{ cand.target.name || t('avUntitled') }} ({{ cand.target.hPath || cand.target.id.slice(0, 8) }})
              </option>
            </select>
          </div>
        </div>

        <table class="av-compare-table">
          <thead>
            <tr>
              <th>{{ t('avCompareColItem') }}</th>
              <th>{{ t('avCompareColSource') }}</th>
              <th>{{ t('avCompareColTarget') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{{ t('avCompareRowId') }}</td>
              <td class="av-mono">
                {{ conflict.source.id }}
              </td>
              <td class="av-mono">
                {{ getActiveCandidate(conflict).target.id }}
              </td>
            </tr>
            <tr>
              <td>{{ t('avCompareRowLocation') }}</td>
              <td>{{ t('avCompareSourceLocation') }}</td>
              <td>{{ getActiveCandidate(conflict).target.hPath || t('avCompareUnknownLocation') }}</td>
            </tr>
            <tr>
              <td>{{ t('avCompareRowFields') }}</td>
              <td>{{ conflict.source.fields.length }}</td>
              <td>{{ getActiveCandidate(conflict).target.fields.length }}</td>
            </tr>
            <tr>
              <td>{{ t('avCompareRowRows') }}</td>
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
              <td>{{ t('avCompareRowViews') }}</td>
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
            {{ t('avDiffAdded', { name }) }}
          </span>
          <span
            v-for="name in getActiveCandidate(conflict).diff.removedFields"
            :key="`rm-${name}`"
            class="av-diff-tag av-diff-tag--remove"
          >
            {{ t('avDiffRemoved', { name }) }}
          </span>
          <span
            v-for="chg in getActiveCandidate(conflict).diff.changedFields"
            :key="`chg-${chg.name}`"
            class="av-diff-tag av-diff-tag--change"
          >
            {{ t('avDiffChanged', {
              name: chg.name, from: formatFieldType(chg.targetType), to: formatFieldType(chg.sourceType),
            }) }}
          </span>
        </div>

        <div
          v-if="conflict.encryptedRestricted"
          class="av-warning-bar"
        >
          {{ t('avEncryptedWarning') }}
        </div>
        <div
          v-else-if="(getActiveCandidate(conflict).target.refBlockCount || 0) > 1"
          class="av-info-bar"
        >
          {{ t('avRefBlockInfo', { count: getActiveCandidate(conflict).target.refBlockCount || 0 }) }}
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
            <span>{{ t('avActionOverwrite') }}</span>
          </label>
          <label class="av-radio-option">
            <input
              type="radio"
              :name="`av-action-${conflict.sourceAvId}`"
              value="copy"
              :checked="getAction(conflict) === 'copy'"
              @change="setAction(conflict, 'copy')"
            />
            <span>{{ t('avActionCopy') }}</span>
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
        {{ t('avBtnCancel') }}
      </button>

      <template v-if="conflicts.length === 1">
        <button
          type="button"
          class="b3-button b3-button--outline"
          @click="handleSingleAction('copy')"
        >
          {{ t('avBtnCopy') }}
        </button>
        <button
          type="button"
          class="b3-button b3-button--text"
          :disabled="conflicts[0].encryptedRestricted"
          @click="handleSingleAction('overwrite')"
        >
          {{ t('avBtnOverwriteAndSend') }}
        </button>
      </template>

      <button
        v-else
        type="button"
        class="b3-button b3-button--text"
        @click="handleConfirm"
      >
        {{ t('avBtnConfirm') }}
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
import { t } from '@/utils/i18n'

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
  color: var(--b3-card-warning-color, var(--b3-theme-on-surface));
}

.av-badge--relation {
  background: var(--b3-card-info-background, rgba(59, 130, 246, 0.14));
  color: var(--b3-card-info-color, var(--b3-theme-on-surface));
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
  background: var(--b3-card-success-background, rgba(16, 185, 129, 0.14));
  color: var(--b3-card-success-color, var(--b3-theme-on-surface));
}

.av-diff-tag--remove {
  background: var(--b3-card-error-background, rgba(239, 68, 68, 0.12));
  color: var(--b3-card-error-color, var(--b3-theme-on-surface));
}

.av-diff-tag--change {
  background: var(--b3-card-warning-background, rgba(245, 158, 11, 0.14));
  color: var(--b3-card-warning-color, var(--b3-theme-on-surface));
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
  color: var(--b3-card-warning-color, var(--b3-theme-on-surface));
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
