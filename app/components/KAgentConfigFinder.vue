<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { $fetch } from '#imports'
import CodeIcon from '@nuxt/ui/components/prose/CodeIcon.vue'
import { AGENT_CONFIG_FOLDERS, AGENT_CONFIG_JSON, AGENT_CONFIG_LIMITS, AGENT_CONFIG_RULES, agentConfigIssues, isAgentConfigPath, type AgentConfigFileView, type AgentConfigIssue, type AgentConfigView } from '#shared/utils/agent-config'
import { useAutosave } from '~/composables/useAutosave'
import { errMsg } from '~/utils/dashboard'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KIconButton from '~/components/KIconButton.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KInset from '~/components/KInset.vue'
import { UIcon, UInput, UTree } from '#components'

const config = defineModel<AgentConfigView>('config', { required: true })
const saveState = defineModel<'idle' | 'saving' | 'saved' | 'error'>('saveState', { required: true })
const saveError = defineModel<string>('saveError', { required: true })
const props = defineProps<{ editable: boolean }>()

const files = computed(() => config.value.files)
const fileByPath = computed(() => new Map(files.value.map(f => [f.path, f])))

interface Node {
  label: string
  path: string
  folder: boolean
  // Part of the base structure, shown before it exists.
  base?: boolean
  // A base file not created yet: its first edit creates it.
  ghost?: boolean
  class?: string
  children?: Node[]
}

const BASE_FILES = [AGENT_CONFIG_RULES, AGENT_CONFIG_JSON]
const FOLDER_HINTS: Record<string, string> = {
  skills: 'One folder per skill, each with a SKILL.md: skills/review/SKILL.md.',
  commands: 'One .md file per command. The file name is the command: review.md runs as /review.',
  agents: 'One .md file per agent. The file name is the agent: reviewer.md is called as @reviewer.',
}

const tree = computed<Node[]>(() => {
  const root: Node[] = []
  const folders = new Map<string, Node>()
  const folderNode = (path: string): Node[] => {
    if (!path) return root
    let node = folders.get(path)
    if (!node) {
      const cut = path.lastIndexOf('/')
      node = { label: path.slice(cut + 1), path, folder: true, base: AGENT_CONFIG_FOLDERS.includes(path), children: [] }
      folders.set(path, node)
      folderNode(cut < 0 ? '' : path.slice(0, cut)).push(node)
    }
    return node.children!
  }
  if (props.editable) {
    for (const dir of AGENT_CONFIG_FOLDERS) folderNode(dir)
    for (const path of BASE_FILES) {
      if (!fileByPath.value.has(path)) root.push({ label: path, path, folder: false, base: true, ghost: true, class: 'text-dimmed' })
    }
  }
  for (const f of files.value) {
    const cut = f.path.lastIndexOf('/')
    folderNode(cut < 0 ? '' : f.path.slice(0, cut)).push({ label: f.path.slice(cut + 1), path: f.path, folder: false, base: BASE_FILES.includes(f.path) })
  }
  const sort = (nodes: Node[]): Node[] => nodes
    .sort((a, b) => a.folder === b.folder ? a.label.localeCompare(b.label) : a.folder ? -1 : 1)
    .map(n => n.folder ? { ...n, children: sort(n.children!) } : n)
  return sort(root)
})

const GHOST_PLACEHOLDERS: Record<string, string> = {
  [AGENT_CONFIG_RULES]: 'Rules the agent follows in every project. The file is created when you type.',
  [AGENT_CONFIG_JSON]: '{ "agent": { }, "command": { } }',
}

function canDelete(node: Node): boolean {
  if (node.ghost) return false
  return !node.base || !node.folder || files.value.some(f => f.path.startsWith(`${node.path}/`))
}

const selectedPath = ref<string>()
const expanded = ref<string[]>([])
const selectedNode = computed(() => {
  const find = (nodes: Node[]): Node | undefined => {
    for (const n of nodes) {
      if (n.path === selectedPath.value) return n
      const hit = n.children && find(n.children)
      if (hit) return hit
    }
  }
  return find(tree.value)
})
const selectedFile = computed<AgentConfigFileView | undefined>(() => {
  const node = selectedNode.value
  if (!node || node.folder) return undefined
  return fileByPath.value.get(node.path) ?? { path: node.path, size: 0, content: '' }
})

// Single-file draft: only the open file can be edited, keeping save/delete/switch race-free.
const draft = ref('')
let pendingSave: { path: string, content: string } | null = null

const autosave = useAutosave(async () => {
  const target = pendingSave
  pendingSave = null
  if (!target) return
  config.value = await $fetch<AgentConfigView>('/api/agent-config/files', {
    method: 'PUT',
    body: target,
  })
})
watch(autosave.state, s => saveState.value = s, { immediate: true })
watch(autosave.error, e => saveError.value = e, { immediate: true })

function syncDraft(path: string | undefined) {
  draft.value = path ? fileByPath.value.get(path)?.content ?? '' : ''
}

watch(tree, () => {
  if (selectedPath.value && !selectedNode.value) selectedPath.value = undefined
  if (!selectedPath.value) {
    const first = files.value.find(f => !f.path.includes('/'))?.path ?? files.value[0]?.path ?? (props.editable ? AGENT_CONFIG_RULES : undefined)
    if (first) select(first)
  }
}, { immediate: true })

watch(selectedPath, (next, prev) => {
  if (prev && prev !== next) {
    if (pendingSave) void autosave.flush()
    else if (autosave.state.value === 'error') autosave.cancel()
  }
  syncDraft(next)
}, { immediate: true })

watch(files, () => {
  if (!pendingSave && autosave.state.value !== 'saving' && autosave.state.value !== 'error') syncDraft(selectedPath.value)
})

watch(() => props.editable, (isEditable) => {
  if (!isEditable) {
    pendingSave = null
    autosave.cancel()
    syncDraft(selectedPath.value)
  }
})

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? '' : path.slice(0, cut)
}

function select(path: string) {
  selectedPath.value = path
  const parents: string[] = []
  for (let dir = parentOf(path); dir; dir = parentOf(dir)) parents.push(dir)
  expanded.value = [...new Set([...expanded.value, ...parents])]
}

function onSelect(node: Node) {
  selectedPath.value = node.path
}

function edit(path: string, value: string) {
  draft.value = value
  const persisted = fileByPath.value.get(path)?.content ?? ''
  if (value === persisted) {
    pendingSave = null
    autosave.cancel()
    return
  }
  const issues = agentConfigIssues(path, value, [...new Set([...files.value.map(f => f.path), path])])
  if (issues.some(i => i.level === 'error')) {
    pendingSave = null
    autosave.invalid(`${path} not saved: fix the errors first`)
    return
  }
  pendingSave = { path, content: value }
  autosave.schedule()
}

const issuesByPath = computed(() => {
  const open = selectedPath.value
  const openHasDraft = props.editable && !!open && (fileByPath.value.has(open) || draft.value !== '')
  const paths = [...new Set([...files.value.map(f => f.path), ...(openHasDraft ? [open] : [])])]
  return new Map(paths.flatMap((path) => {
    const text = path === open && openHasDraft ? draft.value : fileByPath.value.get(path)?.content
    const list = text === undefined || text === null ? [] : agentConfigIssues(path, text, paths)
    return list.length ? [[path, list] as const] : []
  }))
})

function issueLevel(node: Node): AgentConfigIssue['level'] | undefined {
  const levels = [...issuesByPath.value].filter(([path]) => path === node.path || path.startsWith(`${node.path}/`)).flatMap(([, list]) => list.map(i => i.level))
  return levels.includes('error') ? 'error' : levels[0]
}

async function runMutation<T>(fn: () => Promise<T>): Promise<T | undefined> {
  saveState.value = 'saving'
  saveError.value = ''
  try {
    const result = await fn()
    saveState.value = 'saved'
    return result
  }
  catch (e) {
    saveState.value = 'error'
    saveError.value = errMsg(e, 'Not saved')
    return undefined
  }
}

const creating = ref(false)
const newPath = ref('')
const nameInput = ref<{ inputRef?: HTMLInputElement }>()

async function startCreate(parent = '') {
  const node = selectedNode.value
  const dir = parent || (node ? node.folder ? node.path : parentOf(node.path) : '')
  creating.value = true
  newPath.value = dir ? `${dir}/` : ''
  if (dir) expanded.value = [...new Set([...expanded.value, dir])]
  await nextTick()
  nameInput.value?.inputRef?.focus()
}

const createError = computed(() => {
  const path = newPath.value.trim()
  if (!path || path.endsWith('/')) return ''
  if (fileByPath.value.has(path)) return 'Already exists'
  if (!isAgentConfigPath(path)) return 'opencode reads AGENTS.md, opencode.json, skills/<skill>/…, commands/….md and agents/….md'
  if (files.value.some(f => f.path.startsWith(`${path}/`) || path.startsWith(`${f.path}/`))) {
    return 'A file and a folder cannot share the same path'
  }
  return ''
})

async function confirmCreate() {
  const path = newPath.value.trim()
  if (!path || path.endsWith('/') || createError.value) return
  creating.value = false
  await autosave.flush()
  const content = path === AGENT_CONFIG_JSON ? '{}\n' : ''
  const created = await runMutation(async () => {
    config.value = await $fetch<AgentConfigView>('/api/agent-config/files', {
      method: 'PUT',
      body: { path, content },
    })
    return true
  })
  if (created) select(path)
}

const deleting = ref<Node | null>(null)
const confirmDelete = computed({
  get: () => !!deleting.value,
  set: (open) => { if (!open) deleting.value = null },
})
const deleteDetail = computed(() => {
  const node = deleting.value
  if (!node?.folder) return 'The next agent turn runs without it.'
  const count = files.value.filter(f => f.path.startsWith(`${node.path}/`)).length
  return `Deletes the folder and the ${count} file${count === 1 ? '' : 's'} in it.`
})

async function removeNode() {
  const node = deleting.value!
  deleting.value = null
  if (pendingSave && (pendingSave.path === node.path || pendingSave.path.startsWith(`${node.path}/`))) {
    pendingSave = null
    autosave.cancel()
  }
  else {
    await autosave.flush()
  }
  await runMutation(async () => {
    config.value = await $fetch<AgentConfigView>('/api/agent-config/files', {
      method: 'DELETE',
      body: { path: node.path },
    })
  })
}

const folderInput = ref<HTMLInputElement>()
const pendingImport = ref<{ form: FormData, count: number } | null>(null)
const confirmImport = computed({
  get: () => !!pendingImport.value,
  set: (open) => { if (!open) pendingImport.value = null },
})

// The picked folder is the first path segment: ~/.config/opencode arrives as opencode/AGENTS.md.
function pickFolder() {
  const picked = [...folderInput.value?.files ?? []]
  if (folderInput.value) folderInput.value.value = ''
  if (!picked.length) return
  const form = new FormData()
  let count = 0
  let total = 0
  let rulesBytes = 0
  for (const file of picked) {
    const path = file.webkitRelativePath.split('/').slice(1).join('/')
    if (!isAgentConfigPath(path)) continue
    form.append(path, file, 'file')
    count++
    total += file.size
    if (path === AGENT_CONFIG_RULES) rulesBytes = file.size
  }
  if (!count) {
    autosave.invalid('No opencode config in that folder: expected AGENTS.md, opencode.json, skills/, commands/ or agents/')
    return
  }
  if (count > AGENT_CONFIG_LIMITS.files) {
    autosave.invalid(`The folder has ${count} config files, at most ${AGENT_CONFIG_LIMITS.files} are allowed`)
    return
  }
  if (total > AGENT_CONFIG_LIMITS.totalBytes) {
    autosave.invalid('The folder has more than 5 MB of config files')
    return
  }
  if (rulesBytes > AGENT_CONFIG_LIMITS.rulesBytes) {
    autosave.invalid(`${AGENT_CONFIG_RULES} is larger than 32 KB: it is part of every prompt`)
    return
  }
  pendingImport.value = { form, count }
  if (!files.value.length) runImport()
}

async function runImport() {
  const pending = pendingImport.value
  pendingImport.value = null
  if (!pending) return
  pendingSave = null
  autosave.cancel()
  selectedPath.value = undefined
  await runMutation(async () => {
    config.value = await $fetch<AgentConfigView>('/api/agent-config/import', { method: 'POST', body: pending.form })
  })
}

function editorLang(path: string): 'markdown' | 'javascript' | 'bash' {
  if (/\.(json|jsonc|js|mjs|cjs|ts)$/.test(path)) return 'javascript'
  if (/\.(sh|bash)$/.test(path)) return 'bash'
  return 'markdown'
}

function formatSize(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
}
</script>

<template>
  <KInset
    flush
    class="grid overflow-hidden lg:h-96 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
  >
    <div class="flex min-h-0 flex-col border-b border-muted lg:border-e lg:border-b-0">
      <div class="flex h-9 flex-none items-center gap-0.5 border-b border-muted ps-3 pe-1.5">
        <span class="flex-1 text-sm text-muted">Files</span>
        <template v-if="editable">
          <KIconButton
            icon="i-lucide-file-plus"
            size="xs"
            label="New file"
            @click="startCreate()"
          />
          <KIconButton
            icon="i-lucide-folder-up"
            size="xs"
            label="Import a folder, such as ~/.config/opencode"
            @click="folderInput?.click()"
          />
        </template>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
        <form
          v-if="creating"
          class="mb-1 px-1"
          @submit.prevent="confirmCreate"
        >
          <UInput
            ref="nameInput"
            v-model="newPath"
            size="sm"
            icon="i-lucide-file"
            placeholder="commands/review.md"
            aria-label="Path of the new file"
            :color="createError ? 'error' : undefined"
            :highlight="!!createError"
            class="w-full"
            @keydown.esc="creating = false"
            @blur="(!newPath.trim() || newPath.trim().endsWith('/')) && (creating = false)"
          />
          <p
            v-if="createError"
            class="mt-1 text-xs text-error"
          >
            {{ createError }}
          </p>
        </form>

        <UTree
          v-if="tree.length"
          v-model:expanded="expanded"
          :model-value="selectedNode"
          :items="tree"
          :get-key="(node: Node) => node.path"
          :as="{ link: 'div' }"
          color="neutral"
          size="sm"
          :ui="{
            link: 'cursor-pointer min-h-8 px-1.5 py-1 gap-1.5 text-sm hover:before:bg-accented data-selected:before:bg-accented',
            listWithChildren: 'ms-3.5 border-muted',
          }"
          @update:model-value="node => node && onSelect(node as Node)"
        >
          <template #item-leading="{ item, expanded: open }">
            <UIcon
              v-if="(item as Node).folder"
              :name="open ? 'i-lucide-folder-open' : 'i-lucide-folder'"
              class="size-4 shrink-0"
            />
            <CodeIcon
              v-else
              :filename="(item as Node).label"
              class="size-4 shrink-0"
            />
          </template>
          <template #item-trailing="{ item, expanded: open }">
            <UIcon
              v-if="issueLevel(item as Node)"
              name="i-lucide-triangle-alert"
              class="size-4 shrink-0"
              :class="issueLevel(item as Node) === 'error' ? 'text-error' : 'text-warning'"
            />
            <span
              v-if="editable"
              class="flex items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <KIconButton
                v-if="(item as Node).folder"
                icon="i-lucide-plus"
                size="xs"
                :label="`New file in ${(item as Node).path}`"
                @click.stop="startCreate((item as Node).path)"
              />
              <KIconButton
                v-if="canDelete(item as Node)"
                icon="i-lucide-trash-2"
                size="xs"
                :label="`Delete ${(item as Node).path}`"
                @click.stop="deleting = item as Node"
              />
            </span>
            <UIcon
              v-if="(item as Node).folder"
              name="i-lucide-chevron-down"
              class="size-4 shrink-0 text-dimmed transition-transform"
              :class="open ? 'rotate-180' : ''"
            />
          </template>
        </UTree>
        <p
          v-else-if="!creating"
          class="px-2 py-1.5 text-xs leading-relaxed text-muted"
        >
          {{ editable ? 'Empty. Create a file or import your ~/.config/opencode folder.' : 'The folder holds no opencode config files.' }}
        </p>
      </div>
    </div>

    <div class="flex min-h-64 min-w-0 flex-col">
      <template v-if="selectedFile">
        <div class="flex h-9 flex-none items-center gap-2 border-b border-muted ps-3 pe-1.5">
          <CodeIcon
            :filename="selectedFile.path"
            class="size-4 shrink-0"
          />
          <span class="min-w-0 flex-1 truncate text-sm text-default">{{ selectedFile.path }}</span>
          <span
            v-if="!editable"
            class="flex items-center gap-1 text-xs text-muted"
          >
            <UIcon
              name="i-lucide-lock"
              class="size-3.5"
            />
            Read-only
          </span>
          <slot name="actions" />
        </div>
        <ul
          v-if="issuesByPath.get(selectedFile.path)"
          class="flex flex-none flex-col gap-1 border-b border-muted px-3 py-2"
        >
          <li
            v-for="issue in issuesByPath.get(selectedFile.path)"
            :key="issue.message"
            class="flex items-start gap-1.5 text-xs"
            :class="issue.level === 'error' ? 'text-error' : 'text-warning'"
          >
            <UIcon
              name="i-lucide-triangle-alert"
              class="mt-px size-3.5 shrink-0"
            />
            {{ issue.message }}
          </li>
        </ul>
        <p
          v-if="selectedFile.content === null"
          class="p-3 text-xs text-muted"
        >
          Binary file, {{ formatSize(selectedFile.size) }}.
        </p>
        <div
          v-else
          class="min-h-0 flex-1 overflow-y-auto"
        >
          <WorkflowCodeEditor
            :key="selectedFile.path"
            class="h-full [&>div]:h-full [&_.prism-code-editor]:min-h-full! [&_.prism-code-editor]:resize-none!"
            :model-value="editable ? draft : selectedFile.content ?? ''"
            :lang="editorLang(selectedFile.path)"
            :placeholder="selectedNode?.ghost ? GHOST_PLACEHOLDERS[selectedFile.path] : undefined"
            :rows="8"
            :disabled="!editable"
            @update:model-value="edit(selectedFile.path, $event)"
          />
        </div>
      </template>
      <p
        v-else
        class="m-auto p-6 text-xs text-muted"
      >
        {{ selectedNode?.folder ? FOLDER_HINTS[selectedNode.path] ?? selectedNode.path : 'Select a file' }}
      </p>
    </div>

    <input
      ref="folderInput"
      type="file"
      class="hidden"
      webkitdirectory
      multiple
      @change="pickFolder"
    >
    <KConfirmModal
      v-model:open="confirmDelete"
      title="Delete"
      :description="deleting?.path ?? ''"
      :detail="deleteDetail"
      confirm-label="Delete"
      @confirm="removeNode"
    />
    <KConfirmModal
      v-model:open="confirmImport"
      title="Replace the config"
      :description="`Import ${pendingImport?.count ?? 0} file${pendingImport?.count === 1 ? '' : 's'}`"
      :detail="`The import replaces all ${files.length} file${files.length === 1 ? '' : 's'} of the current config.`"
      confirm-label="Replace"
      @confirm="runImport"
    />
  </KInset>
</template>
