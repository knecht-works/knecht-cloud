<script setup lang="ts">
import { UIcon } from '#components'

interface Column {
  key: string
  label?: string
  sortable?: boolean
  ascFirst?: boolean
  end?: boolean
  class?: string
}

defineProps<{
  columns: Column[]
  grid: string
}>()

const sort = defineModel<{ key: string, asc: boolean }>('sort')

function sortBy(column: Column) {
  sort.value = sort.value?.key === column.key
    ? { key: column.key, asc: !sort.value.asc }
    : { key: column.key, asc: !!column.ascFirst }
}
function sortIcon(key: string) {
  if (sort.value?.key !== key) return 'i-lucide-chevrons-up-down'
  return sort.value.asc ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'
}
</script>

<template>
  <div class="k-card overflow-clip">
    <div
      class="sticky top-0 z-10 border-b border-default bg-default px-4.5 py-2.5 text-xs text-dimmed"
      :class="grid"
    >
      <span
        v-for="c in columns"
        :key="c.key"
        :class="[c.class, c.end ? 'justify-self-end' : 'justify-self-start']"
      >
        <button
          v-if="c.sortable"
          type="button"
          class="flex cursor-pointer items-center gap-1 transition-colors hover:text-highlighted"
          @click="sortBy(c)"
        >
          {{ c.label }}
          <UIcon
            :name="sortIcon(c.key)"
            class="size-3"
            :class="sort?.key === c.key ? 'text-highlighted' : ''"
          />
        </button>
        <template v-else>
          {{ c.label }}
        </template>
      </span>
    </div>
    <slot />
  </div>
</template>
