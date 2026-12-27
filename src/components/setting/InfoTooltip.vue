<template>
  <span
    ref="triggerRef"
    class="info-tooltip-trigger"
    role="button"
    tabindex="0"
    :aria-label="text"
    @mouseenter="show"
    @mouseleave="hide"
    @focus="show"
    @blur="hide"
    @click.prevent.stop
    @keydown.escape="hide"
  >
    <svg
      class="info-tooltip-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14zm0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16z" />
      <path d="M5.255 5.786a.237.237 0 0 0 .241.247h.825c.138 0 .248-.113.266-.25.09-.656.54-1.134 1.342-1.134.686 0 1.314.343 1.314 1.168 0 .635-.374.927-.965 1.371-.673.489-1.206 1.06-1.168 1.987l.003.217a.25.25 0 0 0 .25.246h.811a.25.25 0 0 0 .25-.25v-.105c0-.718.273-.927 1.01-1.486.609-.463 1.244-.977 1.244-2.056 0-1.511-1.276-2.241-2.673-2.241-1.267 0-2.655.59-2.75 2.286zm1.557 5.763c0 .533.425.927 1.01.927.609 0 1.028-.394 1.028-.927 0-.552-.42-.94-1.029-.94-.584 0-1.009.388-1.009.94z" />
    </svg>
    <Teleport to="body">
      <div
        v-if="visible"
        ref="popupRef"
        class="info-tooltip-popup"
        role="tooltip"
        :style="popupStyle"
      >
        {{ text }}
      </div>
    </Teleport>
  </span>
</template>

<script setup lang="ts">
import type { CSSProperties } from 'vue'
import {
  nextTick,
  onBeforeUnmount,
  ref,
} from 'vue'

defineProps<{
  /** 提示文案内容 */
  text: string
}>()

const VIEWPORT_PADDING = 8
const TOOLTIP_GAP = 6

const triggerRef = ref<HTMLElement | null>(null)
const popupRef = ref<HTMLElement | null>(null)
const visible = ref(false)
const popupStyle = ref<CSSProperties>({})

const updatePosition = () => {
  const triggerEl = triggerRef.value
  const popupEl = popupRef.value
  if (!triggerEl || !popupEl) return

  const triggerRect = triggerEl.getBoundingClientRect()
  const popupRect = popupEl.getBoundingClientRect()

  // 默认置于触发图标上方，空间不足时翻转到下方
  let top = triggerRect.top - popupRect.height - TOOLTIP_GAP
  if (top < VIEWPORT_PADDING) {
    top = triggerRect.bottom + TOOLTIP_GAP
  }
  const maxTop = window.innerHeight - popupRect.height - VIEWPORT_PADDING
  if (top > maxTop) {
    top = Math.max(VIEWPORT_PADDING, maxTop)
  }

  // 水平方向以触发图标居中，并夹紧在视口内
  let left = triggerRect.left + triggerRect.width / 2 - popupRect.width / 2
  const maxLeft = window.innerWidth - popupRect.width - VIEWPORT_PADDING
  if (left > maxLeft) {
    left = maxLeft
  }
  if (left < VIEWPORT_PADDING) {
    left = VIEWPORT_PADDING
  }

  popupStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    visibility: 'visible',
  }
}

const detachListeners = () => {
  window.removeEventListener('scroll', hide, true)
  window.removeEventListener('resize', hide)
}

const show = async () => {
  if (visible.value) return
  visible.value = true
  // 首次渲染先隐藏以完成真实尺寸测量，避免位置闪跳
  popupStyle.value = {
    top: '0px',
    left: '0px',
    visibility: 'hidden',
  }
  window.addEventListener('scroll', hide, true)
  window.addEventListener('resize', hide)
  await nextTick()
  if (visible.value) {
    updatePosition()
  }
}

function hide() {
  if (!visible.value) return
  visible.value = false
  detachListeners()
}

onBeforeUnmount(() => {
  detachListeners()
})
</script>

<style scoped lang="scss">
.info-tooltip-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--b3-theme-on-surface-light);
  cursor: help;
  border-radius: 50%;
  flex-shrink: 0;
  transition: color 0.15s ease;

  &:hover,
  &:focus-visible {
    color: var(--b3-theme-primary);
    outline: none;
  }
}

.info-tooltip-icon {
  display: block;
}
</style>

<style lang="scss">
.info-tooltip-popup {
  position: fixed;
  z-index: 1000000;
  padding: 5px 8px;
  font-size: 12px;
  font-weight: normal;
  line-height: 17px;
  color: var(--b3-tooltips-color, #fff);
  background-color: var(--b3-tooltips-background, #3b3e43);
  border-radius: var(--b3-border-radius, 4px);
  box-shadow: var(--b3-tooltips-shadow, 0 2px 8px rgba(0, 0, 0, 0.2));
  font-family: var(--b3-font-family);
  width: max-content;
  max-width: min(300px, calc(100vw - 16px));
  box-sizing: border-box;
  white-space: break-spaces;
  overflow-wrap: break-word;
  pointer-events: none;
}
</style>
