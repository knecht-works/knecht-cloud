<script setup lang="ts">
import { useWorkflows } from '~/composables/useWorkflows'
import { computed, ref, watch } from 'vue'
import { workflowRunnable } from '~/utils/workflow-steps'
import { useBranchPicker } from '~/composables/useBranchPicker'
import { useStartRun } from '~/composables/useStartRun'
import KEmptyState from '~/components/KEmptyState.vue'
import KModal from '~/components/KModal.vue'
import KInset from '~/components/KInset.vue'
import { USelectMenu, UFormField, USwitch, UButton, UInput, UIcon } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  project: {
    id: number
    fullName: string
    defaultBranch: string
  }
}>()
const emit = defineEmits<{ runStarted: [runId: number] }>()

const { data: workflowList } = useWorkflows()
const startableWorkflows = computed(() => (workflowList.value ?? []).filter(workflowRunnable))

const selectedBranch = ref(props.project.defaultBranch)
watch(() => props.project.defaultBranch, (branch) => {
  selectedBranch.value = branch
})
const { items: branchItems } = useBranchPicker(
  () => `/api/projects/${props.project.id}/branches`,
  () => props.project.defaultBranch,
)

const withPreview = ref(true)
const query = ref('')

const filteredWorkflows = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return startableWorkflows.value
  return startableWorkflows.value.filter(w =>
    w.name.toLowerCase().includes(q) || w.description?.toLowerCase().includes(q))
})

const { starting, start, startSession } = useStartRun(props.project.id, (runId) => {
  open.value = false
  return emit('runStarted', runId)
})

watch(open, (isOpen) => {
  if (!isOpen) query.value = ''
})
</script>

<template>
  <KModal
    v-model:open="open"
    title="Start session"
    description="Work on a branch yourself, or let a workflow do it."
    size="md"
  >
    <template #default>
      <div class="flex flex-col gap-4">
        <UFormField label="Branch">
          <USelectMenu
            v-model="selectedBranch"
            :items="branchItems"
            icon="i-lucide-git-branch"
            :search-input="{ placeholder: 'Filter branches…' }"
            class="w-full"
          />
        </UFormField>

        <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)]">
          <div class="flex flex-col gap-4">
            <div>
              <div class="text-sm font-medium text-highlighted">
                Session
              </div>
              <p class="text-sm text-muted">
                Work on the branch yourself.
              </p>
            </div>
            <KInset class="flex items-center justify-between gap-4">
              <div class="min-w-0">
                <div class="text-sm font-medium text-default">
                  Boot a preview
                </div>
                <p class="text-xs text-muted">
                  Off checks out the code only.
                </p>
              </div>
              <USwitch
                v-model="withPreview"
                aria-label="Boot a preview"
              />
            </KInset>
            <UButton
              color="primary"
              size="lg"
              block
              class="mt-auto"
              :label="withPreview ? 'Start with preview' : 'Start with code only'"
              :loading="starting"
              @click="startSession(selectedBranch, withPreview)"
            />
          </div>

          <div class="h-px bg-(--border-muted) sm:h-auto" />

          <div class="flex min-w-0 flex-col gap-4">
            <div class="flex items-start justify-between gap-3">
              <div>
                <div class="text-sm font-medium text-highlighted">
                  Workflow
                </div>
                <p class="text-sm text-muted">
                  Let Knecht do the work.
                </p>
              </div>
              <span class="text-xs text-dimmed">{{ startableWorkflows.length }} available</span>
            </div>
            <UInput
              v-model="query"
              icon="i-lucide-search"
              placeholder="Search workflows…"
              aria-label="Search workflows"
              class="w-full"
            />
            <div class="-mx-2.5 -mt-2 flex h-44 flex-col gap-0.5 overflow-y-auto [scrollbar-gutter:stable]">
              <button
                v-for="w in filteredWorkflows"
                :key="w.id"
                type="button"
                class="group flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left ring-inset transition-colors hover:bg-hover focus-visible:outline-none disabled:cursor-default"
                :disabled="starting"
                @click="start(w.id, selectedBranch)"
              >
                <UIcon
                  name="i-lucide-workflow"
                  class="size-4 flex-none text-primary"
                />
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm text-default">{{ w.name }}</span>
                  <span
                    v-if="w.description"
                    class="block truncate text-sm text-dimmed"
                  >{{ w.description }}</span>
                </span>
                <UIcon
                  name="i-lucide-play"
                  class="size-3.5 flex-none text-dimmed opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </button>
              <KEmptyState
                v-if="!filteredWorkflows.length"
                class="px-2.5 py-2"
              >
                {{ startableWorkflows.length ? 'No workflow matches.' : 'No workflows yet.' }}
              </KEmptyState>
            </div>
          </div>
        </div>
      </div>
    </template>
  </KModal>
</template>
