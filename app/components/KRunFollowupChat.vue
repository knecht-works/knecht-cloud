<script setup lang="ts">
import { canSteerPrompt, CHAT_COMMANDS, checkAttachments, CLEAR_COMMAND, COMPACT_COMMAND, inlineAttachmentType } from '#shared/utils/followup'
import type { AgentCatalog } from '#shared/utils/agent-config'
import type { EnvRequest } from '#shared/utils/env'
import { isActiveStatus, type EnvState } from '#shared/utils/run'
import type { RunStatus } from '~/utils/dashboard'
import type { ChatRun, ChatTurn } from '~/composables/useSessionTranscript'
import { CHAT_IMAGES, chatImages, copyToClipboard, PROMPT_TOKEN_NAMES, recallPrompt } from '~/utils/chat'
import { AGENT_IMAGE_FILE } from '#shared/utils/agent-images'
import { replyItems } from '~/utils/chat-activity'
import { useToastError } from '~/composables/useToastError'
import { useFetch, useRoute, useRouter, useToast, useUserSession } from '#imports'
import { useSessionTranscript } from '~/composables/useSessionTranscript'
import { watch, computed, ref, nextTick, onMounted, onUnmounted, provide } from 'vue'
import { RUN_STATUS_META, timeAgo } from '~/utils/dashboard'
import { useProjectAi } from '~/composables/useProjects'
import { useMembers } from '~/composables/useMembers'
import { useResizableHeight } from '~/composables/useResizableHeight'
import KEnvRequest from '~/components/KEnvRequest.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import ChatDivider from '~/components/chat/Divider.vue'
import ChatTurnItem from '~/components/chat/Turn.vue'
import ChatLightbox from '~/components/chat/Lightbox.vue'
import ChatContextRing from '~/components/chat/ContextRing.vue'
import ChatModelPicker from '~/components/chat/ModelPicker.vue'
import ChatPromptEditor from '~/components/chat/PromptEditor.vue'
import KResizeHandle from '~/components/KResizeHandle.vue'
import KPanel from '~/components/KPanel.vue'
import KIconButton from '~/components/KIconButton.vue'
import KLink from '~/components/KLink.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'
import { UChatAttachment, UChatMessages, UChatPromptSubmit, UChatPrompt } from '#components'

const props = defineProps<{
  runId: number
  sessionId: number
  projectId: number
  status: RunStatus
  envState: EnvState
  refusal: string | null
  envRequests: EnvRequest[]
}>()

const emit = defineEmits<{
  changed: []
}>()

const toastError = useToastError()
const toast = useToast()

const { runs, turns, active, ready, refresh, send, steer, unqueue, retry, stop } = useSessionTranscript(props.sessionId, () => props.runId)

const catalogRequest = useFetch<AgentCatalog>(
  () => `/api/sessions/${props.sessionId}/agent-catalog`,
  { default: () => ({ commands: [], agents: [], skills: [] }) },
)
const { data: agentCatalog, refresh: refreshCatalog } = catalogRequest

const activeModel = defineModel<boolean>('active', { default: false })
watch(active, (v, was) => {
  activeModel.value = v
  // A finished turn may have changed .opencode/.
  if (was && !v) void refreshCatalog()
}, { immediate: true })
// What the session offers changes with its work, and a finished turn may have moved the branch or opened a PR.
watch(() => turns.value.some(t => !t.optimistic && isActiveStatus(t.status)), () => emit('changed'))
watch(() => props.status, () => refresh())

const followupHint = computed(() => {
  if (props.envState === 'stopped') return 'The environment is stopped. Sending a message starts it, so the first reply takes a few seconds longer.'
  if (props.envState === 'archived') return 'The environment is archived. Sending a message starts it, so the first reply takes a few minutes longer.'
  return null
})

const projectAiRequest = useProjectAi(props.projectId)
const { data: projectAi } = projectAiRequest
const aiConfigured = computed(() => !!projectAi.value?.effective.aiKeyConfigured)
const promptDisabled = computed(() => !aiConfigured.value || !!props.refusal)

const { data: members } = useMembers()
const { user: currentUser } = useUserSession()
// Mentions carry a display name, not a login: those fall back to initials.
function avatarFor(login: string | null | undefined) {
  const key = login ?? ''
  const member = members.value.find(m => m.login === key.toLowerCase())
  return { src: member?.avatarUrl ?? undefined, alt: member?.name || key || 'You' }
}
function authorAvatar(turn: ChatTurn) {
  return avatarFor(turn.requestedBy)
}

type Entry = { key: string, at: number, order: number } & ({ kind: 'run', run: ChatRun } | { kind: 'turn', turn: ChatTurn, continued: ChatTurn[] })
// The turn after a knecht-preview boot reads as the rest of the reply that asked for it.
function continuationsOf(turn: ChatTurn): ChatTurn[] {
  const next = turns.value.find(t => t.id > turn.id && t.origin !== 'agent')
  return turns.value.filter(t => t.origin === 'agent' && t.id > turn.id && (!next || t.id < next.id))
}

// /clear and /compact empty the window: only what came after the last one is shown, the rows stay in the DB.
const entries = computed<Entry[]>(() => {
  const at = (v: string) => new Date(v).getTime()
  const list: Entry[] = [
    ...runs.value.filter(r => r.kind === 'workflow').map(r => ({ key: `run-${r.id}`, kind: 'run' as const, run: r, at: at(r.createdAt), order: 0 })),
    ...turns.value.filter(t => t.origin !== 'agent').map(t => ({ key: t.key ?? `turn-${t.id}`, kind: 'turn' as const, turn: t, continued: continuationsOf(t), at: at(t.createdAt), order: 1 })),
  ].sort((a, b) => a.at - b.at || a.order - b.order)
  const cleared = list.findLastIndex(e => e.kind === 'turn' && e.turn.prompt === CLEAR_COMMAND)
  const compacted = list.findLastIndex(e => e.kind === 'turn' && e.turn.prompt === COMPACT_COMMAND)
  // The compact turn itself stays: its divider marks the cut.
  return list.slice(Math.max(cleared + 1, compacted))
})
const gallery = computed(() => chatImages(entries.value.flatMap(e => e.kind === 'turn' ? replyItems([e.turn, ...e.continued]) : [])))

// A screenshot linked from an issue comment arrives as ?image=.
const route = useRoute()
const router = useRouter()
const linkedImage = route.query.image
const expanded = ref(typeof linkedImage === 'string' && AGENT_IMAGE_FILE.test(linkedImage) ? linkedImage : null)
watch(expanded, (file) => {
  if (!file && route.query.image) router.replace({ query: { ...route.query, image: undefined } })
})
provide(CHAT_IMAGES, {
  sessionId: props.sessionId,
  open: (file) => {
    expanded.value = file
  },
})
const visibleTurns = computed(() => entries.value.filter(e => e.kind === 'turn').length)

// The ring reads the newest usage report of the current conversation; /clear and /compact start it over, a fresh-context step is not part of it.
const contextUsage = computed(() => {
  for (const entry of [...entries.value].reverse()) {
    if (entry.kind !== 'turn' || entry.turn.freshContext) continue
    const usage = [...entry.turn.items].reverse().find(i => i.type === 'usage' && i.tokens)
    if (usage?.tokens) return { ...usage.tokens, cost: usage.cost }
  }
  return null
})

// Only the status matters to UChatMessages here: the list itself is rendered below.
const chatMessages = computed(() => turns.value.map(t => ({ id: `turn-${t.id}`, role: 'user' as const, parts: [{ type: 'text' as const, text: t.prompt }] })))
const chatStatus = computed(() => active.value ? 'streaming' as const : 'ready' as const)

const listEl = ref<HTMLElement | null>(null)
function scrollToBottom() {
  nextTick(() => listEl.value?.scrollTo({ top: listEl.value.scrollHeight }))
}
// Below the last message, so it would arrive out of sight.
function showEnvRequests() {
  if (props.envRequests.length) scrollToBottom()
}
watch(() => props.envRequests.map(r => r.key).join(), showEnvRequests)
onMounted(showEnvRequests)

const prompt = ref('')
const promptEditor = ref<{ focus: () => void, setCursor: (offset: number) => void } | null>(null)
function focusPrompt() {
  promptEditor.value?.focus()
}

const tokenNames = computed(() => ({
  commands: [...CHAT_COMMANDS.map(c => c.name.slice(1)), ...agentCatalog.value.commands.map(c => c.name)],
  skills: agentCatalog.value.skills.map(s => s.name),
  agents: agentCatalog.value.agents.map(a => a.name),
}))
provide(PROMPT_TOKEN_NAMES, tokenNames)

const MODEL_KEY = `knecht.chat.model:${props.projectId}`
const model = ref<string | null>(null)
onMounted(() => {
  try {
    model.value = localStorage.getItem(MODEL_KEY)
  }
  catch {
    // Storage blocked: the default model is used.
  }
})
watch(model, (v) => {
  try {
    if (v) localStorage.setItem(MODEL_KEY, v)
    else localStorage.removeItem(MODEL_KEY)
  }
  catch {
    // Storage blocked: the choice lasts for this view only.
  }
})

const files = ref<File[]>([])
const attachmentError = computed(() => checkAttachments(files.value)?.message ?? null)
const fileInput = ref<HTMLInputElement | null>(null)
function addFiles(list: Iterable<File>) {
  for (const file of list) {
    if (!files.value.some(f => f.name === file.name && f.size === file.size)) files.value.push(file)
  }
}
function removeFile(i: number) {
  files.value.splice(i, 1)
}
function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(input.files ?? [])
  input.value = ''
}
function onPaste(e: ClipboardEvent) {
  const pasted = [...(e.clipboardData?.files ?? [])]
  if (!pasted.length) return
  e.preventDefault()
  addFiles(pasted)
}
const runningTurn = computed(() => turns.value.find(t => t.status === 'running' && !t.freshContext) ?? null)
const canSteer = computed(() =>
  !promptDisabled.value
  && Boolean(runningTurn.value)
  && canSteerPrompt({
    prompt: prompt.value,
    hasAttachments: files.value.length > 0,
    customCommandNames: agentCatalog.value.commands.map(c => c.name),
    skillNames: agentCatalog.value.skills.map(s => s.name),
    requestedModel: model.value,
    runningModel: runningTurn.value?.model ?? null,
    defaultModel: projectAi.value?.effective.aiModel ?? null,
  }))

const steering = ref(false)
async function steerPrompt(value: string) {
  if (!value || !canSteer.value || steering.value) return
  steering.value = true
  prompt.value = ''
  scrollToBottom()
  try {
    await steer(value, model.value ?? undefined)
  }
  catch (e) {
    prompt.value = value
    toastError('Steer failed', e)
  }
  finally {
    steering.value = false
  }
}

async function submit(text: string) {
  const value = text.trim()
  if (!value || promptDisabled.value) return
  if (text === prompt.value && canSteer.value) {
    await steerPrompt(value)
    return
  }
  const attached = value === CLEAR_COMMAND || value === COMPACT_COMMAND ? [] : files.value
  if (attached.length && attachmentError.value) return
  prompt.value = ''
  files.value = []
  scrollToBottom()
  try {
    await send(value, model.value ? { model: model.value } : {}, attached, currentUser.value?.login ?? null)
  }
  catch {
    // The failed turn shows its error above the message bubble.
  }
}

const stopping = ref(false)
async function stopTurn() {
  if (stopping.value) return
  stopping.value = true
  try {
    await stop()
  }
  catch (e) {
    toastError('Stop failed', e)
  }
  finally {
    stopping.value = false
  }
}

async function retryTurn(turn: ChatTurn) {
  try {
    await retry(turn.id)
  }
  catch (e) {
    toastError('Retry failed', e)
  }
}

async function removeQueued(turn: ChatTurn) {
  try {
    await unqueue(turn.id)
  }
  catch (e) {
    toastError('Could not remove the message', e)
  }
}

async function copyText(text: string) {
  try {
    await copyToClipboard(text)
    toast.add({ title: 'Copied', duration: 1500 })
  }
  catch (e) {
    toast.add({ title: 'Copy failed', description: (e as Error).message, color: 'error' })
  }
}

async function editTurn(turn: ChatTurn, queued: boolean) {
  if (queued) await removeQueued(turn)
  prompt.value = recallPrompt(turn.prompt)
  focusPrompt()
}

// A turn waits whenever an earlier turn is still active, including while its own POST is still in flight.
function isWaiting(turn: ChatTurn): boolean {
  if (turn.status !== 'queued') return false
  return turns.value.some((t) => {
    if (t.id === turn.id || !isActiveStatus(t.status)) return false
    if (turn.optimistic) return !t.optimistic || t.id > turn.id
    return !t.optimistic && t.id < turn.id
  })
}

interface PaletteItem {
  label: string
  description: string
  insert: string
  start: number
  end: number
  badge?: string
}

const cursor = ref(0)

// Esc hides the palette for the current input; typing brings it back.
const paletteDismissed = ref(false)
const paletteMatches = computed<PaletteItem[]>(() => {
  if (paletteDismissed.value) return []
  const text = prompt.value
  const rank = (items: PaletteItem[], q: string) => {
    if (!q) return items
    const lower = q.toLowerCase()
    const filtered = items.filter(i => i.label.slice(1).toLowerCase().includes(lower))
    return filtered.sort((a, b) => Number(b.label.slice(1).toLowerCase().startsWith(lower)) - Number(a.label.slice(1).toLowerCase().startsWith(lower)))
  }
  const skillItem = (s: AgentCatalog['skills'][number], start: number, end: number): PaletteItem => ({
    label: `/${s.name}`,
    description: s.description,
    insert: `/${s.name} `,
    start,
    end,
    badge: s.source === 'project' ? 'project skill' : 'skill',
  })
  if (/^\/\S*$/.test(text)) {
    const commandNames = new Set(tokenNames.value.commands)
    const items: PaletteItem[] = [
      ...CHAT_COMMANDS.map(c => ({ label: c.name, description: c.description, insert: c.name, start: 0, end: text.length })),
      ...agentCatalog.value.commands.map(c => ({
        label: `/${c.name}`,
        description: c.description,
        insert: `/${c.name} `,
        start: 0,
        end: text.length,
        badge: c.source === 'project' ? 'project' : undefined,
      })),
      ...agentCatalog.value.skills.filter(s => !commandNames.has(s.name)).map(s => skillItem(s, 0, text.length)),
    ]
    return rank(items, text.slice(1))
  }
  const pos = Math.min(cursor.value, text.length)
  const slash = /(?:^|\s)\/([\w-]*)$/.exec(text.slice(0, pos))
  if (slash) {
    const q = slash[1] ?? ''
    return rank(agentCatalog.value.skills.map(s => skillItem(s, pos - q.length - 1, pos)), q)
  }
  const agents = agentCatalog.value.agents
  if (!agents.length) return []
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, pos))
  if (!match) return []
  const q = match[1] ?? ''
  const start = pos - q.length - 1
  return rank(agents.map(a => ({
    label: `@${a.name}`,
    description: a.description,
    insert: `@${a.name} `,
    start,
    end: pos,
    badge: a.source === 'project' ? 'project' : undefined,
  })), q)
})
const paletteIndex = ref(0)
watch(paletteMatches, () => {
  paletteIndex.value = 0
})
watch(prompt, () => {
  paletteDismissed.value = false
})

function pickPaletteItem(item: PaletteItem) {
  const after = prompt.value.slice(item.end)
  const insert = item.insert.endsWith(' ') && after.startsWith(' ') ? item.insert.slice(0, -1) : item.insert
  const nextPos = item.start + insert.length
  prompt.value = `${prompt.value.slice(0, item.start)}${insert}${after}`
  cursor.value = nextPos
  nextTick(() => promptEditor.value?.setCursor(nextPos))
}

function lastOwnPrompt(): string | null {
  const turn = [...turns.value].reverse().find(t => t.origin === 'dashboard' && t.prompt !== CLEAR_COMMAND)
  return turn ? recallPrompt(turn.prompt) : null
}

// Runs in the capture phase so the prompt's own Enter and Esc handlers see nothing.
function onPromptKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && paletteMatches.value.length) {
    e.preventDefault()
    e.stopPropagation()
    paletteDismissed.value = true
    return
  }
  if (e.key === 'Escape' && active.value) {
    e.preventDefault()
    e.stopPropagation()
    stopTurn()
    return
  }
  const matches = paletteMatches.value
  if (matches.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      paletteIndex.value = (paletteIndex.value + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length
      return
    }
    const picked = matches[paletteIndex.value]
    if (picked && !e.shiftKey) {
      const complete = e.key === 'Tab'
        ? prompt.value !== picked.insert
        : e.key === 'Enter' && prompt.value !== picked.label && prompt.value !== picked.insert
      if (complete) {
        e.preventDefault()
        e.stopPropagation()
        pickPaletteItem(picked)
        return
      }
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    void submit(prompt.value)
    return
  }
  if (e.key === 'ArrowUp' && !prompt.value) {
    const last = lastOwnPrompt()
    if (last) {
      e.preventDefault()
      prompt.value = last
    }
  }
}

function onWindowKeydown(e: KeyboardEvent) {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  e.preventDefault()
  focusPrompt()
}
onMounted(() => window.addEventListener('keydown', onWindowKeydown))
onUnmounted(() => window.removeEventListener('keydown', onWindowKeydown))

const { el: chatBox, height: chatHeight, startResize } = useResizableHeight(320)

// Last, so every hook above registers first: the chat first renders with its transcript, AI settings and chip names.
await Promise.all([ready, projectAiRequest, catalogRequest])
</script>

<template>
  <KPanel
    title="Follow-up"
    icon="i-lucide-message-circle-reply"
    accent="var(--status-orange)"
    :pad="0"
  >
    <template
      v-if="$slots.action"
      #action
    >
      <slot name="action" />
    </template>
    <div
      ref="chatBox"
      class="flex aspect-video min-h-80 w-full flex-col"
      :style="chatHeight ? { height: `${chatHeight}px`, aspectRatio: 'auto' } : undefined"
    >
      <div
        v-if="visibleTurns || envRequests.length"
        class="relative min-h-0 flex-1"
      >
        <div
          ref="listEl"
          class="k-scrollbar-slim mx-auto h-full w-full max-w-6xl overflow-x-hidden overflow-y-auto px-5 pt-3.5 pb-4"
        >
          <UChatMessages
            :messages="chatMessages"
            :status="chatStatus"
            :ui="{ viewport: 'top-auto bottom-3' }"
            should-auto-scroll
          >
            <template
              v-for="entry in entries"
              :key="entry.key"
            >
              <ChatDivider v-if="entry.kind === 'run'">
                <span class="truncate tabular-nums">{{ entry.run.workflow }} #{{ entry.run.id }}</span>
                <span :style="{ color: RUN_STATUS_META[entry.run.status].text }">{{ RUN_STATUS_META[entry.run.status].label.toLowerCase() }}</span>
                <span v-if="entry.run.freshContext && !turns.some(t => t.runId === entry.run.id && t.origin === 'workflow')">fresh context</span>
                <span>{{ timeAgo(entry.run.createdAt) }}</span>
              </ChatDivider>
              <ChatTurnItem
                v-else
                :turn="entry.turn"
                :continued="entry.continued"
                :waiting="isWaiting(entry.turn)"
                :accepts-turns="!refusal"
                :avatar="authorAvatar(entry.turn)"
                :avatar-for="avatarFor"
                @copy="copyText"
                @edit="editTurn"
                @resend="submit(recallPrompt($event.prompt))"
                @remove="removeQueued"
                @retry="retryTurn"
              />
            </template>
          </UChatMessages>
          <KEnvRequest
            v-if="envRequests.length"
            class="mt-4"
            :session-id="sessionId"
            :requests="envRequests"
            @changed="emit('changed')"
          />
        </div>
      </div>
      <div
        v-else
        class="flex flex-1 flex-col items-center justify-center gap-3 px-5 pt-3.5 pb-4 text-center"
      >
        <KEmptyState class="max-w-80">
          Nothing here yet. Ask the agent to tweak the result, or type / for commands.
        </KEmptyState>
      </div>
      <div class="mx-auto w-full max-w-6xl px-5 pb-3.5">
        <KAlertBanner
          v-if="refusal || !aiConfigured || followupHint"
          icon="i-lucide-triangle-alert"
          tone="warning"
          class="mb-3"
        >
          <template v-if="refusal">
            {{ refusal }}
          </template>
          <template v-else-if="!aiConfigured">
            Add your AI provider key under
            <KLink
              to="/settings/agent"
              highlighted
            >Settings → Agent</KLink>
            first.
          </template>
          <template v-else>
            {{ followupHint }}
          </template>
        </KAlertBanner>
        <KAlertBanner
          v-if="attachmentError"
          icon="i-lucide-triangle-alert"
          tone="error"
          class="mb-3"
        >
          {{ attachmentError }}
        </KAlertBanner>
        <!-- No autofocus (Nuxt UI defaults it on): stealing focus scrolls the page away from the preview above. -->
        <div
          class="relative"
          @keydown.capture="onPromptKeydown"
          @paste="onPaste"
        >
          <ul
            v-if="paletteMatches.length"
            class="k-card absolute inset-x-0 bottom-full z-10 mb-2 flex max-h-56 flex-col overflow-y-auto p-1"
          >
            <li
              v-for="(item, i) in paletteMatches"
              :key="`${item.badge}${item.label}`"
            >
              <button
                type="button"
                class="flex w-full cursor-pointer items-baseline gap-3 rounded-md px-2 py-1.5 text-left"
                :class="i === paletteIndex ? 'bg-hover' : ''"
                @mouseenter="paletteIndex = i"
                @mousedown.prevent="pickPaletteItem(item)"
              >
                <span class="k-mono shrink-0 text-xs text-highlighted">{{ item.label }}</span>
                <span
                  v-if="item.description"
                  class="min-w-0 flex-1 truncate text-xs text-muted"
                >{{ item.description }}</span>
                <span
                  v-if="item.badge"
                  class="shrink-0 text-xs text-dimmed"
                >{{ item.badge }}</span>
              </button>
            </li>
          </ul>
          <UChatPrompt
            v-model="prompt"
            class="w-full"
            :ui="{ root: 'gap-0 sm:gap-1' }"
            :disabled="promptDisabled"
            @submit="submit(prompt)"
          >
            <template #body="{ ui }">
              <ChatPromptEditor
                ref="promptEditor"
                v-model="prompt"
                :class="ui.body()"
                :names="tokenNames"
                :placeholder="agentCatalog.agents.length ? 'Message the agent, / for commands and skills, @ for agents' : 'Message the agent, or type / for commands and skills'"
                :disabled="promptDisabled"
                @submit="submit(prompt)"
                @cursor="cursor = $event"
              />
            </template>
            <template
              v-if="files.length"
              #header
            >
              <div class="flex flex-wrap items-center gap-1.5">
                <UChatAttachment
                  v-for="(file, i) in files"
                  :key="`${file.name}-${file.size}`"
                  :file="file"
                  :type="inlineAttachmentType(file.type) ?? 'application/octet-stream'"
                  :ui="{ root: 'bg-accented pe-9', leading: 'bg-default', remove: 'absolute top-1 end-1 m-0' }"
                  removable
                  @remove="removeFile(i)"
                />
              </div>
            </template>
            <template #footer>
              <div class="flex w-full items-center gap-1">
                <KIconButton
                  icon="i-lucide-plus"
                  label="Attach files (or paste them)"
                  :disabled="promptDisabled"
                  @click="fileInput?.click()"
                />
                <input
                  ref="fileInput"
                  type="file"
                  multiple
                  class="hidden"
                  @change="onFilesPicked"
                >
                <ChatContextRing
                  class="hidden sm:block"
                  :usage="contextUsage"
                  @compact="submit(COMPACT_COMMAND)"
                />
                <ChatModelPicker
                  v-model="model"
                  class="ml-auto"
                  :project-id="projectId"
                  :disabled="promptDisabled"
                />
                <UChatPromptSubmit
                  class="flex-none"
                  color="primary"
                  variant="solid"
                  size="sm"
                  :status="chatStatus"
                  :disabled="promptDisabled || (chatStatus !== 'streaming' && (!prompt.trim() || Boolean(attachmentError)))"
                  @stop="stopTurn"
                />
              </div>
            </template>
          </UChatPrompt>
        </div>
      </div>
    </div>
    <KResizeHandle @start="startResize" />
    <ChatLightbox
      v-model="expanded"
      :session-id="sessionId"
      :files="gallery"
    />
  </KPanel>
</template>
