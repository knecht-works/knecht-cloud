<script setup lang="ts">
defineProps<{
  mouseOnly?: boolean
}>()
</script>

<template>
  <div
    class="grid grid-cols-1 items-start gap-4.5"
    :class="mouseOnly
      ? 'lg:not-pointer-coarse:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]'
      : 'lg:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]'"
  >
    <slot />
    <div
      class="flex flex-col gap-4.5 lg:sticky lg:top-5"
      :class="{ 'pointer-coarse:hidden': mouseOnly }"
    >
      <slot name="side" />
    </div>
  </div>
</template>
