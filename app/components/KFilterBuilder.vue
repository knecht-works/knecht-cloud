<script setup lang="ts">
import { isCompleteCondition, type FilterCondition, type FilterFields } from '#shared/utils/filter'
import { computed, ref, watch } from 'vue'
import KIconButton from '~/components/KIconButton.vue'
import { USelectMenu, UInput, UDropdownMenu, UPopover } from '#components'

const props = defineProps<{
  fields: FilterFields
  options: Record<string, { value: string, label: string }[]>
}>()

const conditions = defineModel<FilterCondition[]>({ required: true })

const active = computed(() => conditions.value.filter(isCompleteCondition).length)

const fieldItems = computed(() => Object.entries(props.fields).map(([value, f]) => ({ value, label: f.label })))

function newCondition(field: string): FilterCondition {
  return { field, op: props.fields[field]?.ops[0] ?? 'is', value: '' }
}

function opItems(field: string): string[] {
  return [...props.fields[field]?.ops ?? []]
}

function setField(i: number, field: string) {
  conditions.value = conditions.value.map((c, ci) => ci === i ? newCondition(field) : c)
}

function update(i: number, patch: Partial<FilterCondition>) {
  conditions.value = conditions.value.map((c, ci) => ci === i ? { ...c, ...patch } : c)
}

function setValues(i: number, values: string[]) {
  const picked = (props.options[conditions.value[i]!.field] ?? []).map(o => o.value).filter(v => values.includes(v))
  update(i, { value: picked.join(',') })
}

function remove(i: number) {
  conditions.value = conditions.value.filter((_, ci) => ci !== i)
}

function add(field: string) {
  conditions.value = [...conditions.value, newCondition(field)]
}

const open = ref(false)

watch(open, (isOpen) => {
  const first = fieldItems.value[0]
  if (isOpen && !conditions.value.length && first) add(first.value)
  if (!isOpen) conditions.value = conditions.value.filter(isCompleteCondition)
})

const addItems = computed(() => fieldItems.value.map(f => ({ label: f.label, onSelect: () => add(f.value) })))
</script>

<template>
  <UPopover
    v-model:open="open"
    :content="{ align: 'start' }"
  >
    <KIconButton
      icon="i-lucide-funnel"
      :color="active ? 'primary' : 'neutral'"
      :variant="active ? 'solid' : 'subtle'"
      label="Filter"
    />
    <template #content>
      <div class="flex w-[min(30rem,calc(100vw-2rem))] flex-col gap-2 p-3">
        <div
          v-for="(c, i) in conditions"
          :key="i"
          class="flex flex-wrap items-center gap-2"
        >
          <USelectMenu
            :model-value="c.field"
            :items="fieldItems"
            value-key="value"
            :search-input="false"
            aria-label="Field"
            size="sm"
            class="w-36 shrink-0"
            @update:model-value="(field: string) => setField(i, field)"
          />
          <USelectMenu
            :model-value="c.op"
            :items="opItems(c.field)"
            :search-input="false"
            aria-label="Operator"
            size="sm"
            class="w-24 shrink-0"
            @update:model-value="(op: string) => update(i, { op })"
          />
          <UInput
            v-if="fields[c.field]?.input === 'version'"
            :model-value="c.value"
            placeholder="e.g. 5.4.3"
            aria-label="Version"
            size="sm"
            class="min-w-32 flex-1"
            @update:model-value="(value: string | number) => update(i, { value: String(value) })"
          />
          <USelectMenu
            v-else-if="fields[c.field]?.multi"
            :model-value="c.value ? c.value.split(',') : []"
            :items="options[c.field] ?? []"
            value-key="value"
            multiple
            :search-input="false"
            placeholder="Choose"
            aria-label="Value"
            size="sm"
            class="min-w-32 flex-1"
            @update:model-value="(values: string[]) => setValues(i, values)"
          />
          <USelectMenu
            v-else
            :model-value="c.value || undefined"
            :items="options[c.field] ?? []"
            value-key="value"
            :search-input="false"
            placeholder="Choose"
            aria-label="Value"
            size="sm"
            class="min-w-32 flex-1"
            @update:model-value="(value: string) => update(i, { value })"
          />
          <KIconButton
            icon="i-lucide-trash-2"
            label="Remove condition"
            @click="remove(i)"
          />
        </div>
        <div>
          <UDropdownMenu :items="addItems">
            <KIconButton
              icon="i-lucide-plus"
              variant="subtle"
              label="Add condition"
            />
          </UDropdownMenu>
        </div>
      </div>
    </template>
  </UPopover>
</template>
