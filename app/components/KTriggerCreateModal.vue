<script setup lang="ts">
import { INTEGRATION_IDS, integrationRole, isTrackerId, type IntegrationId, type TriggerSource } from '#shared/utils/integrations'
import type { TriggerFormDef } from '#shared/utils/trigger-form'
import { computed, ref, watch } from 'vue'
import { useToast, useFetch, $fetch } from '#imports'
import { useToastError } from '~/composables/useToastError'
import { integrationUi } from '~/utils/integrations'
import { useProjects } from '~/composables/useProjects'
import { useIntegrations } from '~/composables/useIntegrations'
import { useBranchPicker } from '~/composables/useBranchPicker'
import KTriggerFormSchedule from '~/components/KTriggerFormSchedule.vue'
import KTriggerForm from '~/components/KTriggerForm.vue'
import { USelectMenu, UFormField, UIcon, NuxtLink, UButton, UModal } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  presetWorkflowId?: number
  presetSource?: 'security'
  presetProjectIds?: number[]
  trigger?: {
    id: number
    source: TriggerSource
    via: IntegrationId | null
    workflowId: number
    projectIds: number[]
    endpoint: string | null
    config: Record<string, unknown>
    branch: string | null
  } | null
}>()
const emit = defineEmits<{ created: [] }>()

const editing = computed(() => !!props.trigger)

const toast = useToast()
const toastError = useToastError()

type Tile = IntegrationId | 'schedule' | 'manual' | 'security'
const isIntegrationTile = (key: Tile): key is IntegrationId => key !== 'schedule' && key !== 'manual' && key !== 'security'
const TILES: { key: Tile, label: string, icon: string }[] = [
  { key: 'schedule', label: 'Schedule', icon: 'i-lucide-clock' },
  { key: 'manual', label: 'Manual', icon: 'i-lucide-mouse-pointer-click' },
  { key: 'security', label: 'Security', icon: 'i-lucide-shield-alert' },
  ...INTEGRATION_IDS.map(id => ({ key: id, ...integrationUi(id) })),
]

const { data: projects } = useProjects()
const { data: integrations } = useIntegrations()
const { data: forms } = useFetch('/api/triggers/forms', { key: 'trigger-forms' })

const tile = ref<Tile>(TILES[0]!.key)
const workflowId = ref<number>()
const projectIds = ref<number[]>([])
const config = ref<Record<string, unknown>>({})
const branch = ref<string | null>(null)
const valid = ref(false)
const creating = ref(false)
const attempted = ref(false)

const source = computed<TriggerSource>(() => (isIntegrationTile(tile.value) ? integrationRole(tile.value) : tile.value))
const integration = computed(() => integrations.value.find(i => i.id === tile.value) ?? null)
function triggerFormFor(src: TriggerSource): TriggerFormDef | null {
  switch (src) {
    case 'git': return forms.value?.git ?? null
    case 'security': return forms.value?.security ?? null
    case 'tracker': return integration.value?.triggerForm ?? null
    case 'schedule':
    case 'manual': return null
    default: return src satisfies never
  }
}
const form = computed(() => triggerFormFor(source.value))

const projectItems = computed(() => (projects.value ?? []).map(p => ({ label: p.fullName, value: p.id })))
const selectedProjects = computed(() => (projects.value ?? []).filter(p => projectIds.value.includes(p.id)))

// Only what every selected project supports: its repository's provider, a tracker it is linked to.
// A trigger being edited keeps its own tile, so a disconnected integration says so instead of vanishing.
const tiles = computed(() => TILES.filter(t => !isIntegrationTile(t.key) || t.key === props.trigger?.via
  || integrations.value.some(i => i.id === t.key && i.configured)))
const supported = (key: Tile) => selectedProjects.value.length > 0 && (!isIntegrationTile(key)
  || selectedProjects.value.every(p => (isTrackerId(key) ? !!p.links[key] : p.repoProvider === key)))
watch(selectedProjects, () => {
  if (selectedProjects.value.length && !supported(tile.value)) tile.value = tiles.value.find(t => supported(t.key))!.key
})

// What the form's option lists are keyed by: the tracker's link key, or the project for git.
const optionTargets = computed(() => selectedProjects.value.flatMap((p) => {
  if (!isTrackerId(tile.value)) return [{ key: String(p.id), name: p.fullName }]
  const key = p.links[tile.value]
  return key ? [{ key, name: key }] : []
}))

const takesBranch = computed(() => !(source.value === 'git' && config.value.kind === 'pull_request'))

// Only branches every selected project has: a run fails on a project without it.
const { items: commonBranches } = useBranchPicker(
  () => projectIds.value.map(id => `/api/projects/${id}/branches`),
  () => branch.value ?? undefined,
)
const branchItems = computed(() => [
  { label: 'Default branch', value: null as string | null },
  ...commonBranches.value.map(b => ({ label: b, value: b as string | null })),
])

// Sync: the edit preload sets the tile first and the config right after.
watch(tile, () => {
  config.value = {}
  valid.value = tile.value === 'manual'
  attempted.value = false
}, { flush: 'sync' })

const canCreate = computed(() => !!workflowId.value && projectIds.value.length > 0)

function body(): Record<string, unknown> {
  const base: Record<string, unknown> = { source: source.value, projectIds: projectIds.value }
  if (isTrackerId(tile.value)) base.integration = tile.value
  if (source.value === 'schedule') {
    base.cron = config.value.cron
    if (typeof config.value.timezone === 'string' && config.value.timezone) {
      base.config = { timezone: config.value.timezone }
    }
  }
  else {
    base.config = config.value
  }
  base.branch = takesBranch.value ? branch.value : null
  return base
}

async function create() {
  attempted.value = true
  if (!canCreate.value || !valid.value) return
  creating.value = true
  try {
    if (props.trigger) {
      await $fetch(`/api/triggers/${props.trigger.id}`, { method: 'PATCH', body: body() })
      emit('created')
      toast.add({ title: 'Trigger updated', color: 'success' })
      open.value = false
      return
    }

    await $fetch('/api/triggers', { method: 'POST', body: { ...body(), workflowId: workflowId.value } })
    emit('created')
    toast.add({ title: 'Trigger created', color: 'success' })
    open.value = false
  }
  catch (e) {
    toastError(editing.value ? 'Failed to update trigger' : 'Failed to create trigger', e)
  }
  finally {
    creating.value = false
  }
}

watch(open, (isOpen) => {
  if (isOpen) {
    if (props.trigger) {
      tile.value = props.trigger.via ?? (props.trigger.source === 'manual' || props.trigger.source === 'security' ? props.trigger.source : 'schedule')
      workflowId.value = props.trigger.workflowId
      projectIds.value = [...props.trigger.projectIds]
      config.value = props.trigger.source === 'schedule'
        ? {
            cron: props.trigger.endpoint ?? '0 9 * * *',
            ...(typeof props.trigger.config.timezone === 'string' && props.trigger.config.timezone
              ? { timezone: props.trigger.config.timezone }
              : {}),
          }
        : { ...props.trigger.config }
      branch.value = props.trigger.branch
      return
    }
    if (props.presetWorkflowId) workflowId.value = props.presetWorkflowId
    if (props.presetSource) tile.value = props.presetSource
    if (props.presetProjectIds?.length) projectIds.value = [...props.presetProjectIds]
    return
  }
  tile.value = TILES[0]!.key
  workflowId.value = undefined
  projectIds.value = []
  config.value = {}
  branch.value = null
  attempted.value = false
}, { immediate: true })
</script>

<template>
  <UModal
    v-model:open="open"
    :title="editing ? 'Edit trigger' : 'New trigger'"
    :description="editing
      ? 'Change how and when this workflow runs.'
      : 'Fire this workflow automatically or on demand.'"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <div class="flex flex-col gap-4 min-h-150">
        <div class="space-y-4 h-full flex-1">
          <UFormField label="Projects">
            <USelectMenu
              v-model="projectIds"
              value-key="value"
              multiple
              :items="projectItems"
              icon="i-lucide-box"
              class="w-full"
            >
              <template #default>
                <span
                  v-if="projectIds.length"
                  class="flex flex-wrap gap-1"
                >
                  <span
                    v-for="item in projectItems.filter(p => projectIds.includes(p.value))"
                    :key="item.value"
                    class="k-code text-xs"
                  >{{ item.label }}</span>
                </span>
                <span
                  v-else
                  class="truncate text-dimmed"
                >Select projects…</span>
              </template>
            </USelectMenu>
          </UFormField>

          <fieldset
            :disabled="!projectIds.length"
            class="space-y-4 disabled:opacity-50"
          >
            <UFormField label="Branch">
              <USelectMenu
                v-if="takesBranch"
                v-model="branch"
                value-key="value"
                :items="branchItems"
                icon="i-lucide-git-branch"
                :search-input="{ placeholder: 'Filter branches…' }"
                class="w-full"
              />
              <USelectMenu
                v-else
                :model-value="null"
                value-key="value"
                :items="[{ label: 'Pull request branch', value: null }]"
                icon="i-lucide-git-pull-request"
                disabled
                class="w-full"
              />
            </UFormField>
            <div>
              <div
                class="grid gap-2"
                :style="{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 150px))` }"
              >
                <button
                  v-for="src in tiles"
                  :key="src.key"
                  type="button"
                  class="flex cursor-pointer flex-col items-center gap-1.5 rounded-md border p-4 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="!supported(src.key)"
                  :class="tile === src.key
                    ? 'border-(--primary-border) bg-(--lime-950)'
                    : 'border-muted bg-(--surface-muted) enabled:hover:border-default'"
                  @click="tile = src.key"
                >
                  <UIcon
                    :name="src.icon"
                    class="size-5"
                    :class="tile === src.key ? 'text-primary' : 'text-dimmed'"
                  />
                  <span
                    class="text-xs font-medium"
                    :class="tile === src.key ? 'text-highlighted' : 'text-muted'"
                  >{{ src.label }}</span>
                </button>
              </div>
            </div>
            <div>
              <KTriggerFormSchedule
                v-if="source === 'schedule'"
                v-model:config="config"
                v-model:valid="valid"
              />
              <p
                v-else-if="source === 'manual'"
                class="rounded-md border border-muted bg-(--surface-muted) px-3 py-2.5 text-2xs leading-normal text-muted"
              >
                Runs only when you start it: the Run button in the workflow's trigger list starts one run in every selected project.
              </p>
              <p
                v-else-if="integration && !integration.configured"
                class="rounded-md border border-muted bg-(--surface-muted) px-3 py-2.5 text-2xs leading-normal text-muted"
              >
                {{ integration.name }} is not connected yet. Connect it in
                <NuxtLink
                  to="/settings/integrations"
                  class="text-toned underline underline-offset-2"
                >Settings → Integrations</NuxtLink>
                first.
              </p>
              <KTriggerForm
                v-else-if="form"
                :key="tile"
                v-model:config="config"
                v-model:valid="valid"
                :form="form"
                :show-issues="attempted"
                :option-targets="optionTargets"
              />
            </div>
          </fieldset>
        </div>
        <div class="flex justify-end gap-2">
          <UButton
            size="lg"
            :label="editing ? 'Save changes' : 'Create trigger'"
            color="primary"
            :loading="creating"
            :disabled="!canCreate"
            @click="create"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
