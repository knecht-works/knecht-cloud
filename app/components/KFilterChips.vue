<script setup lang="ts">
import { isCompleteCondition, type FilterCondition, type FilterFields } from '#shared/utils/filter'
import { computed } from 'vue'
import KIconButton from '~/components/KIconButton.vue'

const props = defineProps<{
  fields: FilterFields
  options: Record<string, { value: string, label: string }[]>
}>()

const conditions = defineModel<FilterCondition[]>({ required: true })

function valueLabel(c: FilterCondition) {
  const label = (value: string) => props.options[c.field]?.find(o => o.value === value)?.label ?? value
  return props.fields[c.field]?.multi ? c.value.split(',').map(label).join(', ') : label(c.value)
}

const chips = computed(() => conditions.value.flatMap((c, i) => isCompleteCondition(c) ? [{ c, i }] : []))

function remove(i: number) {
  conditions.value = conditions.value.filter((_, ci) => ci !== i)
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <span
      v-for="{ c, i } in chips"
      :key="i"
      class="flex h-8 items-center gap-1 rounded-md border border-default bg-elevated pl-2.5 pr-1 text-sm"
    >
      <span class="text-default">{{ fields[c.field]?.label ?? c.field }} {{ c.op }}</span>
      <span class="font-medium text-highlighted">{{ valueLabel(c) }}</span>
      <KIconButton
        size="xs"
        icon="i-lucide-x"
        label="Remove filter"
        @click="remove(i)"
      />
    </span>
  </div>
</template>
