<script setup lang="ts">
import { isCompositeType, MAX_STEP_DEPTH } from '#shared/utils/workflow'
import { WORKFLOW_DND } from '~/composables/useStepDnd'
import { RAIL_CTX } from '~/composables/useWorkflowRail'
import type { WorkflowStep } from '~/utils/dashboard'
import type { RegisteredStepDef } from '~/utils/workflow-steps'
import { computed, inject, ref } from 'vue'
import { STEP_KIND_COLOR } from '~/utils/dashboard'
import { STEP_DEFS } from '~/utils/workflow-steps'
import WorkflowAddButton from '~/components/workflow/AddButton.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KModal from '~/components/KModal.vue'
import KPickTile from '~/components/KPickTile.vue'
import { UInput } from '#components'

const props = defineProps<{
  list: WorkflowStep[]
  depth: number
}>()

const rail = inject(RAIL_CTX)!
const dnd = inject(WORKFLOW_DND)!
const droppable = computed(() => dnd.canDropIn(props.list, props.depth))

const open = ref(false)
const query = ref('')

const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  const byGroup = new Map<string, RegisteredStepDef[]>()
  for (const d of STEP_DEFS) {
    if (props.depth >= MAX_STEP_DEPTH && isCompositeType(d.type)) continue
    if (q && !d.label.toLowerCase().includes(q) && !d.type.includes(q) && !d.hint.toLowerCase().includes(q)) continue
    byGroup.set(d.group, [...(byGroup.get(d.group) ?? []), d])
  }
  return [...byGroup.entries()].map(([label, items]) => ({ label, items }))
})

function pick(type: WorkflowStep['type']) {
  rail.addStep(type, props.list)
  open.value = false
  query.value = ''
}

function pickFirst() {
  const first = groups.value[0]?.items[0]
  if (first) pick(first.type)
}
</script>

<template>
  <WorkflowAddButton
    :label="droppable ? 'Drop step here' : 'Add step here'"
    :variant="depth > 1 ? 'nested' : 'step'"
    :highlight="droppable"
    :class="depth > 1 && list.length > 0 && 'mt-2'"
    @click="open = true"
  />
  <KModal
    v-model:open="open"
    title="Add step"
    description="Pick the step that runs next."
    size="md"
  >
    <template #default>
      <div class="flex flex-col gap-4">
        <UInput
          v-model="query"
          icon="i-lucide-search"
          placeholder="Search steps…"
          aria-label="Search steps"
          autofocus
          class="w-full"
          @keydown.enter="pickFirst"
        />
        <div class="k-scrollbar-slim -mr-4 flex h-[55vh] max-h-[40rem] flex-col gap-4 overflow-y-auto pr-2.5 [scrollbar-gutter:stable]">
          <KEmptyState v-if="!groups.length">
            No step matches "{{ query }}".
          </KEmptyState>
          <div
            v-for="g in groups"
            :key="g.label"
          >
            <div class="mb-2 text-sm font-medium text-default">
              {{ g.label }}
            </div>
            <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <KPickTile
                v-for="d in g.items"
                :key="d.type"
                :label="d.label"
                :hint="d.hint"
                @click="pick(d.type)"
              >
                <template #icon>
                  <KStepIcon
                    :icon="d.icon"
                    :color="STEP_KIND_COLOR[d.kind]"
                    :size="26"
                    :radius="6"
                  />
                </template>
              </KPickTile>
            </div>
          </div>
        </div>
      </div>
    </template>
  </KModal>
</template>
