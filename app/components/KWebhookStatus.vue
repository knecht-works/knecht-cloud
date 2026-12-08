<script setup lang="ts">
import type { ConnectionStatus, WebhookRejectReason } from '#shared/utils/connection-form'
import { keyPreview } from '#shared/utils/key-preview'
import { useToast } from '#imports'
import { computed, ref } from 'vue'
import { timeAgo, errMsg } from '~/utils/dashboard'
import { copyText } from '~/utils/clipboard'
import KStatusBadge from '~/components/KStatusBadge.vue'
import { UButton, UInput } from '#components'

const props = defineProps<{
  name: string
  connection: ConnectionStatus
  setupUrl: string
  rejectCopy: Record<WebhookRejectReason, string>
  eventCopy: Record<string, string>
  // The tool mints the secret and the admin pastes it here; otherwise Knecht's own secret is copied into the tool.
  pasted: boolean
  editable: boolean
  saveSecret: (secret: string) => Promise<void>
}>()

const toast = useToast()

function humanSummary(summary: string): string {
  const [event, key] = summary.split(' ')
  return `${props.eventCopy[event ?? ''] ?? event} ${key ?? ''}`.trim()
}

const state = computed(() => {
  const c = props.connection
  if (!c.webhookSecret) return { tone: 'waiting' as const, badge: 'Not set up', detail: `Create the webhook in ${props.name} and paste its secret below` }
  const rejected = c.lastRejected
  const delivered = c.lastDelivery
  if (rejected && (!delivered || rejected.at > delivered.at)) {
    return { tone: 'error' as const, badge: 'Rejected', detail: `${props.name} sent a delivery ${timeAgo(rejected.at)} ${props.rejectCopy[rejected.reason]}` }
  }
  if (delivered) return { tone: 'ok' as const, badge: 'Receiving events', detail: `${humanSummary(delivered.summary)}, ${timeAgo(delivered.at)}` }
  return { tone: 'waiting' as const, badge: 'Waiting', detail: `Waiting for ${props.name}` }
})
const badgeMeta = computed(() => {
  const s = state.value
  if (s.tone === 'ok') return { dot: 'primary' as const, text: 'var(--primary)', label: s.badge }
  if (s.tone === 'error') return { dot: 'error' as const, text: 'var(--status-error)', label: s.badge }
  return { dot: 'neutral' as const, text: 'var(--text-muted)', label: s.badge }
})
const detailsOpen = ref(false)
const showDetails = computed(() => state.value.tone !== 'ok' || detailsOpen.value)

async function copy(label: string, text: string | null) {
  if (!text) return
  try {
    await copyText(text)
    toast.add({ title: `${label} copied`, color: 'success' })
  }
  catch {
    toast.add({ title: `Could not copy the ${label.toLowerCase()}`, color: 'error' })
  }
}

const secretEditing = ref(false)
const secretDraft = ref('')
const secretError = ref('')
const secretSaving = ref(false)
async function submitSecret() {
  secretError.value = ''
  if (!secretDraft.value.trim()) {
    secretError.value = 'Paste the secret of the webhook.'
    return
  }
  secretSaving.value = true
  try {
    await props.saveSecret(secretDraft.value.trim())
    secretDraft.value = ''
    secretEditing.value = false
    toast.add({ title: 'Webhook secret saved', color: 'success' })
  }
  catch (e) {
    secretError.value = errMsg(e, 'Could not save the secret.')
  }
  finally {
    secretSaving.value = false
  }
}
</script>

<template>
  <div class="mt-4 rounded-md border border-default bg-elevated px-4 py-3.5">
    <div class="flex flex-wrap items-center gap-3">
      <div class="min-w-0 flex-[1_1_12rem]">
        <div class="flex items-center gap-3 text-sm text-highlighted">
          Webhook
          <KStatusBadge
            v-if="state.tone !== 'ok'"
            :meta="badgeMeta"
          />
        </div>
        <div
          class="text-xs"
          :class="[state.tone === 'error' ? 'text-error' : 'text-muted', state.tone === 'ok' ? '' : 'mt-1.5']"
        >
          {{ state.detail }}
        </div>
      </div>
      <KStatusBadge
        v-if="state.tone === 'ok'"
        :meta="badgeMeta"
      />
      <UButton
        v-if="state.tone === 'ok'"
        color="neutral"
        variant="ghost"
        size="sm"
        :icon="detailsOpen ? 'i-lucide-minus' : 'i-lucide-plus'"
        :aria-label="detailsOpen ? 'Hide webhook' : 'Show webhook'"
        @click="() => { detailsOpen = !detailsOpen }"
      />
      <UButton
        v-else
        :to="setupUrl"
        target="_blank"
        color="primary"
        size="sm"
        :label="`Set up in ${name}`"
      />
    </div>

    <div
      v-if="showDetails"
      class="mt-3 border-t border-muted pt-3"
    >
      <p
        v-if="state.tone !== 'ok'"
        class="mb-3 max-w-3xl text-xs leading-relaxed text-muted"
      >
        <slot name="instructions" />
      </p>
      <div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
        <span class="k-label">URL</span>
        <span class="k-code min-w-0 max-w-full justify-self-start truncate text-xs">{{ connection.webhookUrl }}</span>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-copy"
          class="justify-self-end"
          aria-label="Copy webhook URL"
          @click="copy('Webhook URL', connection.webhookUrl)"
        />
        <span class="k-label">Secret</span>
        <template v-if="connection.webhookSecret && !secretEditing">
          <span class="k-code min-w-0 max-w-full justify-self-start truncate text-xs">{{ keyPreview(connection.webhookSecret) }}</span>
          <span class="flex gap-1">
            <UButton
              v-if="pasted && editable"
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-pencil"
              aria-label="Replace webhook secret"
              @click="() => { secretEditing = true }"
            />
            <UButton
              v-else-if="editable"
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-copy"
              aria-label="Copy webhook secret"
              @click="copy('Webhook secret', connection.webhookSecret)"
            />
          </span>
        </template>
        <template v-else-if="pasted && editable">
          <UInput
            v-model="secretDraft"
            type="password"
            aria-label="Webhook secret"
            :color="secretError ? 'error' : undefined"
            :highlight="!!secretError"
            class="w-full max-w-md"
            @keydown.enter.prevent="submitSecret"
          />
          <span class="flex gap-1 justify-self-end">
            <UButton
              v-if="secretEditing"
              color="neutral"
              variant="subtle"
              label="Cancel"
              @click="() => { secretEditing = false; secretDraft = ''; secretError = '' }"
            />
            <UButton
              color="primary"
              label="Save"
              :loading="secretSaving"
              @click="submitSecret"
            />
          </span>
        </template>
        <template v-else>
          <span class="text-xs text-dimmed">Not set</span>
          <span />
        </template>
      </div>
      <p
        v-if="secretError"
        class="mt-2 text-xs leading-normal text-error"
      >
        {{ secretError }}
      </p>
    </div>
  </div>
</template>
