<script setup lang="ts">
import { DOT_COLOR_VAR } from '~/utils/dashboard'

withDefaults(defineProps<{
  color?: keyof typeof DOT_COLOR_VAR
  size?: number
}>(), {
  color: 'primary',
  size: 6,
})
</script>

<template>
  <span
    class="inline-flex flex-none rounded-full"
    :style="{ width: `${size}px`, height: `${size}px`, background: DOT_COLOR_VAR[color] ?? DOT_COLOR_VAR.primary }"
  />
</template>
