<script setup lang="ts">
import { WORKFLOW_DND } from '~/composables/useStepDnd'
import { RAIL_CTX } from '~/composables/useWorkflowRail'
import type { WorkflowStep } from '~/utils/dashboard'
import type { VarGroup } from '~/utils/workflow-steps'
import { inject, computed, ref } from 'vue'
import { workflowStepMeta } from '~/utils/workflow-steps'
import { flattenSteps } from '#shared/utils/workflow'
import type { NodeStatus } from '~/utils/step-status'
import { TREAT, issueSummary, STEP_STATUS_META } from '~/utils/step-status'
import { STEP_KIND_COLOR } from '~/utils/dashboard'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import WorkflowStepSettings from '~/components/workflow/StepSettings.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSpinner from '~/components/KSpinner.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import { UIcon } from '#components'

const props = defineProps<{
  step: WorkflowStep
  list: WorkflowStep[]
  index: number
  depth: number
  groups: VarGroup[]
  last?: boolean
}>()

const rail = inject(RAIL_CTX)!
const dnd = inject(WORKFLOW_DND)!

const top = computed(() => props.depth === 1)
const meta = computed(() => workflowStepMeta(props.step))
const editable = computed(() => rail.editable.value)
const open = computed(() => rail.openSteps.value.has(props.step))

const node = computed<NodeStatus>(() =>
  rail.statuses.value.get(props.step.id ?? '') ?? { status: open.value ? 'selected' : 'idle' })
const status = computed(() => node.value.status)

const issues = computed(() => {
  const own = flattenSteps([props.step])
  return rail.issues.value.filter(issue => issue.step && own.includes(issue.step))
})

const dragged = computed(() => dnd.drag.value?.kind === 'step' && dnd.drag.value.step === props.step)
const armed = ref(false)

const list = computed(() => props.list)

const borderClass = computed(() => {
  if (status.value === 'running' || status.value === 'error') return TREAT[status.value].border
  if (editable.value && issues.value.length) return 'border-(--status-orange)'
  if (open.value) return 'border-accented'
  return TREAT[status.value].border
})

const confirmRemove = ref(false)
const nestedCount = computed(() => flattenSteps([props.step]).length - 1)

function remove() {
  confirmRemove.value = false
  const [removed] = list.value.splice(props.index, 1)
  if (removed) rail.openSteps.value.delete(removed)
}
</script>

<template>
  <div
    class="flex gap-3.5"
    :style="{ opacity: dragged ? 0.45 : TREAT[status].dim ? 0.55 : 1 }"
    :draggable="armed"
    @dragstart.stop="dnd.startStepDrag(step, list, $event)"
    @dragover="dnd.overRow(list, depth, index, $event)"
    @dragend="dnd.endDrag"
  >
    <div
      v-if="top"
      class="flex w-7.5 flex-none flex-col items-center"
    >
      <span
        v-if="status === 'done'"
        class="tabular-nums grid size-7.5 flex-none place-items-center rounded-full bg-(--primary-bg) text-primary"
      >
        <UIcon
          name="i-lucide-check"
          class="size-4"
        />
      </span>
      <span
        v-else-if="status === 'running'"
        class="grid size-7.5 flex-none place-items-center rounded-full bg-(--status-orange-bg)"
      >
        <KSpinner
          class="size-4 text-(--status-orange)"
        />
      </span>
      <span
        v-else-if="status === 'error'"
        class="tabular-nums grid size-7.5 flex-none place-items-center rounded-full bg-(--status-error-bg) text-sm font-semibold text-(--status-error)"
      >!</span>
      <span
        v-else-if="status === 'skipped'"
        class="tabular-nums grid size-7.5 flex-none place-items-center rounded-full border border-muted bg-default text-dimmed"
      >-</span>
      <span
        v-else
        class="tabular-nums grid size-7.5 flex-none place-items-center rounded-full text-xs font-semibold"
        :class="editable && issues.length
          ? 'bg-(--status-orange-bg) text-(--status-orange)'
          : status === 'selected'
            ? 'border border-accented bg-accented text-default'
            : 'border border-accented bg-default text-muted'"
      >{{ index + 1 }}</span>
      <span
        v-if="!last"
        class="my-1 w-0.5 flex-1 rounded-sm bg-(--border-default)"
        style="min-height: 16px"
      />
    </div>

    <div
      :id="`step-card-${step.id}`"
      class="relative min-w-0 flex-1 overflow-hidden border transition-colors"
      :class="[top ? 'mb-3 rounded-lg' : 'rounded-md', borderClass, TREAT[status].bg]"
    >
      <span
        v-if="TREAT[status].accent"
        class="absolute inset-y-0 left-0 z-10 w-1"
        :class="TREAT[status].accent"
      />
      <div
        data-step-head
        class="group/row flex items-center"
        :class="top ? 'gap-2.5 py-2.5 pl-2.5 pr-3' : 'gap-2 py-2 pl-2 pr-2.5'"
      >
        <span
          v-if="editable"
          class="flex flex-none cursor-grab text-dimmed transition-colors hover:text-muted active:cursor-grabbing"
          aria-label="Drag to reorder"
          @mousedown="armed = true"
          @mouseup="armed = false"
        >
          <UIcon
            name="i-lucide-grip-vertical"
            class="size-4"
          />
        </span>
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center text-left"
          :class="top ? 'gap-3' : 'gap-2.5'"
          :aria-label="open ? 'Collapse settings' : 'Open settings'"
          @click="rail.toggleStep(step)"
        >
          <KStepIcon
            :icon="meta.icon"
            :color="STEP_KIND_COLOR[meta.kind]"
            :size="top ? 34 : 26"
            :radius="top ? 8 : 6"
          />
          <span class="min-w-0 flex-1">
            <span
              class="block truncate font-medium text-highlighted"
              :class="top ? 'text-sm' : 'text-xs'"
            >{{ meta.label }}</span>
            <span
              class="block truncate"
              :class="[top ? 'text-sm' : 'text-xs', status === 'error' ? 'text-(--status-error)' : editable && issues.length ? 'text-(--status-orange)' : 'text-muted']"
            >
              {{ editable && issues.length ? issueSummary({ step, issues }) : (meta.detail || 'Not configured yet') }}
            </span>
          </span>
        </button>
        <span
          v-if="node.runs != null && node.runs > 1"
          class="flex-none text-xs tabular-nums text-dimmed"
        >×{{ node.runs }}</span>
        <KStatusBadge
          v-if="STEP_STATUS_META[status]"
          :meta="STEP_STATUS_META[status]!"
        />
        <KIconButton
          v-if="editable"
          size="xs"
          icon="i-lucide-trash-2"
          label="Remove step"
          class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover/row:opacity-100"
          @click="confirmRemove = true"
        />
        <UIcon
          name="i-lucide-chevron-down"
          class="size-4 flex-none cursor-pointer text-dimmed transition duration-300 hover:text-muted"
          :class="{ 'rotate-180': open }"
          @click="rail.toggleStep(step)"
        />
      </div>

      <div
        class="grid transition-[grid-template-rows] duration-300 ease-out"
        :style="{ gridTemplateRows: open ? '1fr' : '0fr' }"
      >
        <div class="overflow-hidden">
          <WorkflowStepSettings
            v-if="open"
            :step="step"
            :issues="issues.filter(issue => issue.step === step)"
            :groups="groups"
            :editable="editable"
            :root="rail.root.value"
          />
        </div>
      </div>

      <slot name="body" />
    </div>
    <KConfirmModal
      v-model:open="confirmRemove"
      title="Remove step"
      description="This cannot be undone."
      :detail="nestedCount ? `Removes “${meta.label}” and the ${nestedCount} ${nestedCount === 1 ? 'step' : 'steps'} inside it.` : `Removes “${meta.label}” from this workflow.`"
      confirm-label="Remove"
      @confirm="remove"
    />
  </div>
</template>
