<script setup lang="ts">
withDefaults(defineProps<{
  as?: string
  flush?: boolean
}>(), {
  as: 'div',
})
</script>

<template>
  <component
    :is="as"
    class="rounded-md border border-default bg-elevated"
    :class="flush ? '' : 'px-3.5 py-3'"
  >
    <slot />
  </component>
</template>
