<script setup lang="ts">
import { connectionIssues, normalizeConnection, type ConnectionFormDef } from '#shared/utils/connection-form'
import type { IntegrationId } from '#shared/utils/integrations'
import { useIntegrationConnection } from '~/composables/useIntegrationConnection'
import { computed, reactive, watch, ref } from 'vue'
import { integrationUi } from '~/utils/integrations'
import KSecretField from '~/components/KSecretField.vue'
import KWebhookStatus from '~/components/KWebhookStatus.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KPanel from '~/components/KPanel.vue'
import KIconButton from '~/components/KIconButton.vue'
import KLink from '~/components/KLink.vue'
import { UButton, UDropdownMenu, UInput, UFormField } from '#components'

const props = defineProps<{ id: IntegrationId, name: string, form: ConnectionFormDef, editable: boolean }>()

const { connection, error, connecting, disconnecting, connect, disconnect, saveSecret } = await useIntegrationConnection(props.id, props.name)

const secretKeys = computed(() => props.form.fields.filter(f => f.type === 'secret').map(f => f.key))
const values = reactive<Record<string, string>>({})
function load() {
  const c = connection.value
  if (!c) return
  for (const field of props.form.fields) {
    values[field.key] = field.type === 'secret' ? '' : c.values[field.key] ?? field.default ?? ''
  }
}

const dirty = computed(() => props.form.fields.some((field) => {
  const value = values[field.key]?.trim() ?? ''
  if (field.type === 'secret') return !!value
  return value !== (connection.value?.values[field.key] ?? field.default ?? '')
}))

// Live refreshes (e.g. a webhook delivery) must not wipe an edit.
watch(connection, (_, previous) => {
  if (!previous || !dirty.value) load()
}, { immediate: true })

const fieldErrors = ref<Record<string, string>>({})
async function submit() {
  const next = normalizeConnection(props.form, values)
  // An empty secret on a connected integration keeps the stored one.
  const keepsStored = (key: string) => !!connection.value?.connected && secretKeys.value.includes(key) && !next[key]
  const issues = Object.fromEntries(Object.entries(connectionIssues(props.form, next)).filter(([key]) => !keepsStored(key)))
  fieldErrors.value = issues
  if (Object.keys(issues).length) return
  if (await connect(next)) load()
}

const showActions = computed(() => props.editable && !!connection.value && (!connection.value.connected || dirty.value))

const state = computed(() => {
  const c = connection.value
  if (!c?.connected) return 'off'
  return c.webhookSecret ? 'ok' : 'noEvents'
})
const STATE_CLASS = { off: 'text-dimmed', ok: 'text-primary', noEvents: 'text-(--status-orange)' } as const
const stateText = computed(() => {
  if (!connection.value) return 'Checking…'
  if (state.value === 'off') return 'Not connected'
  const connected = `Connected as ${connection.value.accountName}`
  return state.value === 'ok' ? connected : `${connected}, webhook secret missing`
})

const confirmingDisconnect = ref(false)
async function confirmDisconnect() {
  if (!await disconnect()) return
  confirmingDisconnect.value = false
  load()
}

const setupUrl = computed(() => props.form.webhook.setupUrl.replace(/\{(\w+)\}/g, (_, key: string) => connection.value?.values[key] ?? ''))
</script>

<template>
  <KPanel
    :title="name"
    :icon="integrationUi(id).icon"
    :accent="integrationUi(id).color"
  >
    <template #action>
      <span
        class="text-xs"
        :class="STATE_CLASS[state]"
      >
        {{ stateText }}
      </span>
      <UDropdownMenu
        v-if="editable && connection?.connected"
        :items="[{ label: 'Disconnect', icon: 'i-lucide-unplug', color: 'error', onSelect: () => { confirmingDisconnect = true } }]"
        :content="{ align: 'end' }"
      >
        <KIconButton
          icon="i-lucide-ellipsis-vertical"
          size="xs"
          class="-mr-2 ml-2"
          :label="`Actions for ${name}`"
        />
      </UDropdownMenu>
    </template>

    <p class="mb-4 max-w-4xl text-sm text-muted">
      {{ form.intro }}
      <KLink
        v-if="form.docs"
        :to="form.docs.url"
        target="_blank"
      >{{ form.docs.label }}</KLink>
    </p>

    <form
      class="grid grid-cols-1 items-start gap-x-5 gap-y-4 @2xl:grid-cols-2 @4xl:[grid-template-columns:var(--cols)]"
      :style="{ '--cols': `repeat(${form.fields.length}, minmax(0, 1fr))${showActions ? ' auto' : ''}` }"
      @submit.prevent="submit"
    >
      <UFormField
        v-for="field in form.fields"
        :key="field.key"
        :label="field.label"
        :error="fieldErrors[field.key]"
      >
        <KSecretField
          v-if="field.type === 'secret'"
          v-model="values[field.key]!"
          :preview="connection?.previews[field.key]"
          :placeholder="field.placeholder"
          :disabled="!editable"
          :invalid="!!fieldErrors[field.key]"
        />
        <UInput
          v-else
          v-model="values[field.key]"
          :placeholder="field.placeholder"
          :disabled="!editable"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
          :color="fieldErrors[field.key] ? 'error' : undefined"
          :highlight="!!fieldErrors[field.key]"
          class="w-full"
        />
      </UFormField>
      <div
        v-if="showActions"
        class="flex gap-2 xl:mt-7"
      >
        <UButton
          type="submit"
          color="primary"
          :label="connection?.connected ? 'Save' : 'Connect'"
          :loading="connecting"
        />
      </div>
    </form>

    <p
      v-if="error"
      class="mt-4 text-sm text-error"
    >
      {{ error }}
    </p>

    <KWebhookStatus
      v-if="connection?.connected"
      :name="name"
      :connection="connection"
      :setup-url="setupUrl"
      :reject-copy="form.webhook.rejectCopy"
      :event-copy="form.webhook.events"
      :pasted="form.webhook.secret === 'pasted'"
      :editable="editable"
      :save-secret="saveSecret"
    >
      <template #instructions>
        {{ form.webhook.instructions }}
      </template>
    </KWebhookStatus>

    <p
      v-if="connection?.connected && !connection.accountId"
      class="mt-4 text-sm text-error"
    >
      Reconnect once so mentions and "assigned to Knecht" triggers know the account.
    </p>

    <KConfirmModal
      v-model:open="confirmingDisconnect"
      :title="`Disconnect ${name}?`"
      :description="`Triggers from ${name} stop working.`"
      :detail="`Knecht deletes the stored credentials and the webhook secret. To use ${name} again, connect it and set up the webhook anew.`"
      confirm-label="Disconnect"
      :loading="disconnecting"
      @confirm="confirmDisconnect"
    />
  </KPanel>
</template>
