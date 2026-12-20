<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { $fetch, useFetch } from '#imports'
import type { AgentConfigView } from '#shared/utils/agent-config'
import { errMsg } from '~/utils/dashboard'
import { useBranchPicker } from '~/composables/useBranchPicker'
import KModal from '~/components/KModal.vue'
import { UButton, UFormField, UInputMenu, USelectMenu } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ config: AgentConfigView }>()
const emit = defineEmits<{ connected: [view: AgentConfigView] }>()

type RepoItem = { fullName: string, owner: string, name: string, defaultBranch: string, label: string, description?: string }
const { data: repos, status: reposStatus, execute: loadRepos } = useFetch('/api/github/repos', {
  immediate: false,
  server: false,
  transform: rows => rows.map(r => ({ fullName: r.fullName, owner: r.owner, name: r.name, defaultBranch: r.defaultBranch, label: r.fullName, description: r.description ?? undefined }) as RepoItem),
})
const repo = ref<string>()
const branch = ref<string>()
const dir = ref('')
const selectedRepo = computed(() => repos.value?.find(r => r.fullName === repo.value))
const { items: branches, loading: loadingBranches } = useBranchPicker(
  () => selectedRepo.value ? `/api/github/repos/${selectedRepo.value.owner}/${selectedRepo.value.name}/branches` : null,
  () => selectedRepo.value?.defaultBranch,
)
watch(repo, (r, old) => {
  if (!r || r === old) return
  if (r === props.config.repo && props.config.branch) {
    branch.value = props.config.branch
    dir.value = props.config.dir ?? ''
  }
  else {
    branch.value = selectedRepo.value?.defaultBranch
    dir.value = ''
  }
})

const folders = ref<string[]>([])
const loadingFolders = ref(false)
watch(() => [selectedRepo.value?.owner, selectedRepo.value?.name, branch.value] as const, async ([owner, name, b], _, onCleanup) => {
  folders.value = []
  loadingFolders.value = false
  if (!owner || !name || !b || import.meta.server) return
  let stale = false
  onCleanup(() => stale = true)
  loadingFolders.value = true
  try {
    const list = await $fetch<string[]>(`/api/github/repos/${owner}/${name}/folders`, { query: { branch: b } })
    if (stale) return
    folders.value = list
  }
  catch {
    // No suggestions: the folder can still be typed.
  }
  finally {
    if (!stale) loadingFolders.value = false
  }
}, { immediate: true })

const connected = computed(() => props.config.source === 'github')
const replaced = computed(() => connected.value ? 0 : props.config.files.length)
const error = ref('')
watch(open, (isOpen) => {
  if (!isOpen) return
  if (!repos.value) loadRepos()
  repo.value = props.config.repo ?? undefined
  branch.value = props.config.branch ?? undefined
  dir.value = props.config.dir ?? ''
  error.value = ''
})

const formId = useId()
const saving = ref(false)
async function save() {
  saving.value = true
  error.value = ''
  try {
    const view = await $fetch<AgentConfigView>('/api/agent-config/source', {
      method: 'PUT',
      body: {
        source: 'github',
        repo: repo.value,
        branch: branch.value,
        dir: dir.value.trim(),
      },
    })
    emit('connected', view)
    open.value = false
  }
  catch (e) {
    error.value = errMsg(e, 'Could not read the repository')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="connected ? 'Change the repository' : 'Use a GitHub repository'"
    description="Sync your global opencode config on every push."
  >
    <form
      :id="formId"
      class="flex flex-col gap-4"
      @submit.prevent="save"
    >
      <UFormField
        label="Repository"
        help="Contains AGENTS.md, opencode.json, skills/, commands/ or agents/."
      >
        <USelectMenu
          v-model="repo"
          :items="repos ?? []"
          value-key="fullName"
          :filter-fields="['label', 'description']"
          :loading="reposStatus === 'pending'"
          icon="i-simple-icons-github"
          placeholder="Pick a repository"
          class="w-full"
        />
      </UFormField>
      <div class="flex flex-col gap-2">
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="Branch">
            <USelectMenu
              v-model="branch"
              :items="branches"
              :loading="loadingBranches"
              :disabled="!repo"
              icon="i-lucide-git-branch"
              placeholder="Branch"
              class="w-full"
            />
          </UFormField>
          <UFormField label="Folder">
            <UInputMenu
              v-model="dir"
              mode="autocomplete"
              open-on-click
              :items="folders"
              :loading="loadingFolders"
              :disabled="!repo || !branch"
              icon="i-lucide-folder"
              placeholder="/"
              class="w-full"
            />
          </UFormField>
        </div>
        <p
          v-if="error"
          class="text-sm text-error"
        >
          {{ error }}
        </p>
        <p
          v-else-if="replaced"
          class="text-sm text-muted"
        >
          The {{ replaced }} file{{ replaced === 1 ? '' : 's' }} managed in Knecht {{ replaced === 1 ? 'is' : 'are' }} replaced by the repository's. Import {{ replaced === 1 ? 'it' : 'them' }} into the repository first if you still need {{ replaced === 1 ? 'it' : 'them' }}.
        </p>
      </div>
    </form>
    <template #footer>
      <UButton
        type="submit"
        :form="formId"
        size="lg"
        label="Save"
        :disabled="!repo || !branch"
        :loading="saving"
      />
    </template>
  </KModal>
</template>
