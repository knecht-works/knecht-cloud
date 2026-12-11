<script setup lang="ts">
import { computed, ref } from 'vue'
import { $fetch, useFetch, useToast, useUserSession } from '#imports'
import type { AgentConfigSource, AgentConfigView } from '#shared/utils/agent-config'
import { useMembers } from '~/composables/useMembers'
import { useToastError } from '~/composables/useToastError'
import KPanel from '~/components/KPanel.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KSegmented from '~/components/KSegmented.vue'
import KAgentConfigRepoModal from '~/components/KAgentConfigRepoModal.vue'
import KInset from '~/components/KInset.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KAgentConfigFinder from '~/components/KAgentConfigFinder.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KLink from '~/components/KLink.vue'
import { UIcon } from '#components'

const toast = useToast()
const toastError = useToastError()
const { user } = useUserSession()
const { data: members } = await useMembers()
const isOwner = computed(() => !!members.value?.find(m => m.id === user.value?.id)?.isOwner)

const { data: config, refresh } = await useFetch<AgentConfigView>('/api/agent-config', { key: 'agent-config' })

const SOURCES = [
  { value: 'knecht', label: 'Manual' },
  { value: 'github', label: 'GitHub' },
] as const
const repoModal = ref(false)
const source = computed<AgentConfigSource>({
  get: () => repoModal.value ? 'github' : config.value?.source ?? 'knecht',
  set: (value) => {
    if (value === 'github') repoModal.value = true
    else if (config.value?.source === 'github') manageInKnecht()
  },
})

const editable = computed(() => isOwner.value && config.value?.source === 'knecht')

function onConnected(view: AgentConfigView) {
  config.value = view
  if (view.source === 'github' && view.repo) {
    toast.add({ title: `Synced ${view.files.length} file${view.files.length === 1 ? '' : 's'} from ${view.repo}`, color: 'success' })
  }
}

async function manageInKnecht() {
  try {
    config.value = await $fetch<AgentConfigView>('/api/agent-config/source', { method: 'PUT', body: { source: 'knecht' } })
  }
  catch (e) {
    toastError('Could not switch the source', e)
  }
}

const syncing = ref(false)
async function sync() {
  syncing.value = true
  const before = config.value?.revision
  try {
    config.value = await $fetch<AgentConfigView>('/api/agent-config/sync', { method: 'POST' })
    toast.add({
      title: config.value.revision === before ? 'Already up to date' : `Synced ${config.value.revision?.slice(0, 7)} from ${config.value.repo}`,
      color: 'success',
    })
  }
  catch (e) {
    toastError('Sync failed', e)
    await refresh()
  }
  finally {
    syncing.value = false
  }
}

const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const saveError = ref('')
</script>

<template>
  <KPanel
    title="Global opencode config"
    icon="i-lucide-folder-cog"
    accent="var(--status-orange)"
  >
    <template #action>
      <KSaveStatus
        :state="saveState"
        :error-text="saveError"
      />
    </template>

    <p class="mb-4 max-w-3xl text-xs leading-relaxed text-muted">
      Rules, skills, commands and agents from opencode's global config folder (~/.config/opencode),
      for every project. A project's own .opencode folder wins on the same name.
      Model, MCP servers and plugins stay set in Knecht. The agent may do everything unless a permission in opencode.json denies it.
    </p>

    <div>
      <KSettingRow
        label="Source"
        :hint="config?.source === 'github'
          ? 'The files come from the repository and are read-only here.'
          : isOwner
            ? 'Edit the files here, or import your local folder.'
            : 'Managed by an owner in Knecht.'"
      >
        <KSegmented
          v-if="isOwner"
          v-model="source"
          :options="SOURCES"
          class="h-9 @2xl:mt-0.5"
        />
        <p
          v-else
          class="text-sm text-default"
        >
          {{ SOURCES.find(s => s.value === config?.source)?.label }}
        </p>
      </KSettingRow>

      <KSettingRow
        v-if="config?.source === 'github'"
        label="Repository"
        hint="Knecht syncs on every push to the branch."
      >
        <KInset
          flush
          class="flex h-9 items-center gap-2 ps-3 pe-1 @2xl:mt-0.5"
        >
          <UIcon
            name="i-simple-icons-github"
            class="size-4 shrink-0 text-muted"
          />
          <span class="min-w-0 flex-1 truncate text-sm">
            <KLink
              :to="`https://github.com/${config.repo}`"
              target="_blank"
            >{{ config.repo }}</KLink>
          </span>
          <div
            v-if="isOwner"
            class="flex"
          >
            <KIconButton
              icon="i-lucide-pencil"
              size="xs"
              label="Change the repository"
              @click="repoModal = true"
            />
            <KIconButton
              icon="i-lucide-trash-2"
              size="xs"
              label="Remove the repository"
              @click="manageInKnecht"
            />
          </div>
        </KInset>
      </KSettingRow>
    </div>

    <KAlertBanner
      v-if="config?.error"
      icon="i-lucide-triangle-alert"
      class="mt-4"
    >
      The last sync failed: {{ config.error }}. Knecht keeps using the files below.
    </KAlertBanner>

    <KAgentConfigFinder
      v-if="config"
      v-model:config="config"
      v-model:save-state="saveState"
      v-model:save-error="saveError"
      :editable="editable"
      class="mt-5"
    >
      <template
        v-if="isOwner && config.source === 'github'"
        #actions
      >
        <KIconButton
          icon="i-lucide-refresh-cw"
          size="xs"
          label="Sync now"
          :loading="syncing"
          @click="sync"
        />
      </template>
    </KAgentConfigFinder>

    <KAgentConfigRepoModal
      v-if="config"
      v-model:open="repoModal"
      :config="config"
      @connected="onConnected"
    />
  </KPanel>
</template>
