<script setup lang="ts">
defineProps<{
  active: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="active"
    :disabled="disabled"
    class="relative h-5 w-9 flex-none rounded-full border transition-colors"
    :class="disabled ? 'cursor-not-allowed border-muted' : 'cursor-pointer border-default'"
    :style="{ background: disabled ? (active ? 'var(--ui-bg-accented)' : 'var(--ui-bg)') : active ? 'var(--primary)' : 'var(--ui-bg-accented)' }"
    @click.stop.prevent="emit('toggle')"
  >
    <span
      class="absolute top-0.5 size-3.5 rounded-full transition-all"
      :style="{
        left: active ? '18px' : '2px',
        background: disabled ? (active ? 'var(--text-dimmed)' : 'var(--ui-bg-accented)') : active ? 'var(--on-primary)' : 'var(--text-dimmed)',
      }"
    />
  </button>
</template>
