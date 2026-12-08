<script setup lang="ts">
import type { WorkflowStep } from '~/utils/dashboard'
import { ref, computed } from 'vue'
import { STEP_DEFS } from '~/utils/workflow-steps'
import type { RegisteredStepDef } from '~/utils/workflow-steps'
import { STEP_KIND_COLOR } from '~/utils/dashboard'
import KStepIcon from '~/components/KStepIcon.vue'
import KPanel from '~/components/KPanel.vue'
import { UInput, UIcon } from '#components'

const props = defineProps<{ editable: boolean }>()
const emit = defineEmits<{
  add: [type: WorkflowStep['type']]
  drag: [type: WorkflowStep['type']]
  dragend: []
}>()

const query = ref('')

const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  const defs = q
    ? STEP_DEFS.filter(d =>
        d.label.toLowerCase().includes(q) || d.type.includes(q) || d.hint.toLowerCase().includes(q))
    : STEP_DEFS
  const byGroup = new Map<string, RegisteredStepDef[]>()
  for (const d of defs) {
    byGroup.set(d.group, [...(byGroup.get(d.group) ?? []), d])
  }
  return [...byGroup.entries()].map(([label, items]) => ({ label, items }))
})

function add(type: WorkflowStep['type']) {
  if (!props.editable) return
  emit('add', type)
  query.value = ''
}

function onDragStart(type: WorkflowStep['type'], e: DragEvent) {
  if (!props.editable) return
  emit('drag', type)
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'copy'
    e.dataTransfer.setData('text/plain', type)
  }
}

function addTop() {
  const top = groups.value[0]?.items[0]
  if (top) add(top.type)
}
</script>

<template>
  <KPanel
    title="Step library"
    icon="i-lucide-plus"
  >
    <div class="flex flex-col gap-4">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        placeholder="Search steps…"
        :disabled="!editable"
        aria-label="Search steps"
        size="sm"
        class="w-full"
        @keydown.enter="addTop"
      />

      <p
        v-if="!groups.length"
        class="px-1 text-xs text-muted"
      >
        No step matches "{{ query }}".
      </p>

      <div
        v-for="g in groups"
        :key="g.label"
      >
        <div class="mb-2 text-sm font-medium text-default">
          {{ g.label }}
        </div>
        <div class="flex flex-col gap-1.5">
          <button
            v-for="d in g.items"
            :key="d.type"
            type="button"
            :disabled="!editable"
            :draggable="editable"
            class="flex cursor-grab items-center gap-2.5 rounded-md border border-default bg-elevated px-3 py-2.5 text-left transition-colors hover:border-accented hover:bg-accented active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50"
            @click="add(d.type)"
            @dragstart="onDragStart(d.type, $event)"
            @dragend="emit('dragend')"
          >
            <KStepIcon
              :icon="d.icon"
              :color="STEP_KIND_COLOR[d.kind]"
              :size="26"
              :radius="6"
            />
            <span class="min-w-0 flex-1">
              <span class="block text-xs text-default">{{ d.label }}</span>
              <span class="block truncate text-xs text-dimmed">{{ d.hint }}</span>
            </span>
            <UIcon
              name="i-lucide-plus"
              class="size-3.5 flex-none text-dimmed"
            />
          </button>
        </div>
      </div>
    </div>
  </KPanel>
</template>
