<script setup lang="ts">
import { projectEnv } from '#shared/utils/env-spec'
import type { IntegrationId } from '#shared/utils/integrations'
import { useToastError } from '~/composables/useToastError'
import { useRoute, $fetch } from '#imports'
import { useProject } from '~/composables/useProjects'
import { ref, watch, computed } from 'vue'
import { useAutosave } from '~/composables/useAutosave'
import { useSavedField } from '~/composables/useSavedField'
import { useWorkflows } from '~/composables/useWorkflows'
import { useIntegrations } from '~/composables/useIntegrations'
import { integrationUi } from '~/utils/integrations'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KPromptField from '~/components/KPromptField.vue'
import KMemory from '~/components/KMemory.vue'
import KPanel from '~/components/KPanel.vue'
import KSettingsMcp from '~/components/KSettingsMcp.vue'
import KSettingsAi from '~/components/KSettingsAi.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KLink from '~/components/KLink.vue'
import { USwitch, USelectMenu, UIcon, UTooltip } from '#components'

const toastError = useToastError()
const id = Number(useRoute().params.id)

const { data: project } = await useProject(id)

const agentInstructions = ref(project.value?.agentInstructions ?? '')
const { state: instructionsState, error: instructionsError, schedule: scheduleInstructions } = useAutosave(async () => {
  await $fetch(`/api/projects/${id}`, {
    method: 'PATCH',
    body: { agentInstructions: agentInstructions.value },
  })
})
watch(agentInstructions, () => {
  if (agentInstructions.value === (project.value?.agentInstructions ?? '')) return
  scheduleInstructions()
})

const autoMemory = useSavedField(computed(() => project.value?.autoMemory ?? true), 'autoMemory', async (value) => {
  await $fetch(`/api/projects/${id}`, { method: 'PATCH', body: { autoMemory: value } })
}, 0)

const mentionPreview = ref(project.value?.mentionPreview ?? true)
async function setMentionPreview(value: boolean) {
  mentionPreview.value = value
  try {
    await $fetch(`/api/projects/${id}`, { method: 'PATCH', body: { mentionPreview: value } })
  }
  catch (e) {
    mentionPreview.value = !value
    toastError('Failed to save', e)
  }
}
const hasBootCommands = computed(() => !!project.value && !!projectEnv(project.value).bootCommands.value.trim())

const { data: workflows } = await useWorkflows()
const starterItems = computed(() =>
  (workflows.value ?? [])
    .filter(w => w.publishedAt)
    .map(w => ({ label: w.name, value: w.id })),
)
const starterWorkflowId = ref<number | null>(project.value?.starterWorkflowId ?? null)
async function setStarter(value: number | null) {
  const previous = starterWorkflowId.value
  starterWorkflowId.value = value
  try {
    await $fetch(`/api/projects/${id}`, { method: 'PATCH', body: { starterWorkflowId: value } })
  }
  catch (e) {
    starterWorkflowId.value = previous
    toastError('Failed to save', e)
  }
}
const { data: integrations } = await useIntegrations()
const mentionIntegrations = computed(() => integrations.value.filter(i => i.receivesEvents))
function mentionHint(i: { id: IntegrationId, accountName: string | null }) {
  const { as, on } = integrationUi(i.id).mention
  const name = as ?? i.accountName
  return `Mention ${name ? `@${name}` : 'the Knecht account'} on ${on}.`
}
</script>

<template>
  <div
    v-if="project"
    class="flex flex-col gap-4.5"
  >
    <KSettingsAi :project-id="project.id" />
    <KSettingsMcp :project-id="project.id" />
    <div class="grid grid-cols-1 gap-4.5 xl:grid-cols-2">
      <KPanel
        title="Agent instructions"
        icon="i-lucide-list-checks"
        accent="var(--status-orange)"
      >
        <template #action>
          <KSaveStatus
            v-if="instructionsState !== 'idle'"
            :state="instructionsState"
            :error-text="instructionsError"
          />
        </template>
        <div>
          <p class="mb-2.5 text-sm text-muted">
            Rules the agent follows in this project only, on top of the global AGENTS.md from the
            <KLink
              to="/settings/agent"
            >Agent settings</KLink>.
          </p>
          <div class="k-code-box">
            <KPromptField
              v-model="agentInstructions"
              label="Agent instructions"
              no-commands
              content-class="min-h-64 px-2.5 py-2"
              placeholder="Styles live in src/css. Use the existing design tokens, never raw hex values."
            />
          </div>
        </div>
      </KPanel>
      <!-- Without its own size, a long list scrolls instead of making both panels taller. -->
      <KMemory
        :owner="`/api/projects/${id}`"
        accent="var(--status-orange)"
        class="xl:max-h-none xl:contain-size"
        empty="Add what the agent should always know in this project."
        delete-description="The agent forgets the following note."
      >
        <template #settings>
          <KSettingRow
            label="Automatic memory"
            hint="Agents add, edit and delete notes as they learn."
          >
            <div class="flex items-center gap-2">
              <KSaveStatus
                v-if="autoMemory.state === 'error'"
                state="error"
                :error-text="autoMemory.error"
              />
              <USwitch
                v-model="autoMemory.value"
                aria-label="Automatic memory"
              />
            </div>
          </KSettingRow>
        </template>
      </KMemory>
    </div>
    <KPanel
      title="Mentions"
      icon="i-lucide-at-sign"
      accent="var(--status-orange)"
    >
      <KSettingRow label="Start with a preview">
        <template #hint>
          Boots the app so Knecht can check its work. Off: code only, faster.
          <template v-if="mentionPreview && !hasBootCommands">
            Needs boot commands. Until then, mentions work on the code only.
            <KLink
              :to="`/projects/${id}/settings`"
            >Add them in Environment</KLink>.
          </template>
        </template>
        <USwitch
          :model-value="mentionPreview"
          aria-label="Start with a preview"
          @update:model-value="setMentionPreview"
        />
      </KSettingRow>
      <KSettingRow
        label="Setup workflow"
        hint="Runs once before the first mention in a thread, for example to seed test data."
      >
        <USelectMenu
          :model-value="starterItems.find(i => i.value === starterWorkflowId)"
          :items="starterItems"
          placeholder="None"
          clear
          aria-label="Setup workflow"
          class="w-full"
          @update:model-value="(item: { value: number } | null | undefined) => setStarter(item?.value ?? null)"
        />
      </KSettingRow>
      <KSettingRow
        label="Works in"
        hint="Mention Knecht in a comment. It does what you ask and replies in the thread."
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <UTooltip
            v-for="i in mentionIntegrations"
            :key="i.id"
            :text="mentionHint(i)"
          >
            <span
              tabindex="0"
              class="flex h-8 items-center gap-2 rounded-md border border-default px-2.5 text-sm text-default outline-hidden"
            >
              <UIcon
                :name="integrationUi(i.id).icon"
                class="size-4"
                :style="{ color: integrationUi(i.id).color }"
              />
              {{ i.name }}
            </span>
          </UTooltip>
        </div>
      </KSettingRow>
    </KPanel>
  </div>
</template>
