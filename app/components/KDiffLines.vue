<script setup lang="ts">
import type { DiffLine } from '#shared/utils/line-diff'

defineProps<{ lines: DiffLine[] }>()

const LINE = {
  added: { sign: '+', color: 'text-primary' },
  removed: { sign: '-', color: 'text-(--status-error)' },
  same: { sign: ' ', color: 'text-dimmed' },
}
</script>

<template>
  <pre class="k-mono whitespace-pre-wrap wrap-anywhere px-3 py-2 text-xs leading-relaxed"><span
    v-for="(line, i) in lines"
    :key="i"
    class="block"
    :class="LINE[line.type].color"
  >{{ LINE[line.type].sign }} {{ line.text }}</span></pre>
</template>
