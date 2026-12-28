<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { $fetch } from '#imports'
import type { RequestOf } from '#shared/utils/agent-requests'
import { errMsg } from '~/utils/dashboard'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KInsetFooter from '~/components/KInsetFooter.vue'
import KSecretField from '~/components/KSecretField.vue'
import { UButton, UFormField } from '#components'

const props = defineProps<{
  sessionId: number
  requests: RequestOf<'env'>[]
}>()

const emit = defineEmits<{
  changed: []
}>()

const values = reactive<Record<string, string>>({})
const errors = reactive<Record<string, string>>({})
const saving = ref<string[]>([])

watch(() => props.requests, (requests) => {
  for (const { key, suggested } of requests) {
    if (suggested && values[key] === undefined) values[key] = suggested
  }
}, { immediate: true })

// A saved key stays busy until the session answers without it, or its empty field would flash up.
watch(() => props.requests, () => {
  saving.value = []
})

// An input drops the line breaks of what is pasted into it, such as those of a private key.
function pasteLines(event: ClipboardEvent, key: string) {
  const text = event.clipboardData?.getData('text').trim().replaceAll('\r\n', '\n')
  if (!text?.includes('\n')) return
  event.preventDefault()
  values[key] = text
}

const filled = computed(() => props.requests.filter(r => values[r.key]?.trim() || r.suggested === '').map(r => r.key))
const isOnlyFilled = (key: string) => filled.value.length === 1 && filled.value[0] === key
async function save(keys: string[]) {
  const answers = props.requests.filter(r => keys.includes(r.key)).map(({ id, key }) => ({ id, value: values[key]?.trim() ?? '' }))
  if (!answers.length || saving.value.length) return
  saving.value = keys
  for (const key of keys) errors[key] = ''
  try {
    await $fetch(`/api/sessions/${props.sessionId}/answers`, { method: 'POST', body: { answers } })
    for (const key of keys) values[key] = ''
  }
  catch (e) {
    errors[keys[0]!] = errMsg(e, 'Could not save the value. Try again.')
    saving.value = []
  }
  emit('changed')
}
</script>

<template>
  <KInset flush>
    <div class="flex flex-col gap-4 px-3.5 py-3">
      <form
        v-for="request in requests"
        :key="request.key"
        @submit.prevent="save([request.key])"
        @paste="pasteLines($event, request.key)"
      >
        <UFormField
          :error="errors[request.key] || undefined"
        >
          <template #label>
            <span class="break-all">{{ request.key }}</span>
          </template>
          <template #help>
            <span class="wrap-anywhere">{{ request.replaces ? `Replaces the saved value. ${request.reason}` : request.reason }}</span>
          </template>
          <KSecretField
            :model-value="values[request.key] ?? ''"
            :placeholder="request.suggested === '' ? 'Leave it empty' : 'Paste it or leave it empty'"
            :disabled="saving.includes(request.key)"
            :invalid="!!errors[request.key]"
            @update:model-value="values[request.key] = $event"
          >
            <KIconButton
              type="submit"
              :color="isOnlyFilled(request.key) ? 'primary' : 'neutral'"
              icon="i-lucide-save"
              label="Save value"
              :disabled="!!saving.length && !saving.includes(request.key)"
              :loading="saving.length === 1 && saving[0] === request.key"
              size="md"
              :variant="isOnlyFilled(request.key) ? 'solid' : 'subtle'"
            />
          </KSecretField>
        </UFormField>
      </form>
      <UButton
        v-if="filled.length > 1"
        :label="filled.length === requests.length ? 'Save all' : `Save ${filled.length}`"
        color="primary"
        class="self-start"
        :loading="saving.length > 1"
        :disabled="saving.length === 1"
        @click="save(filled)"
      />
    </div>
    <KInsetFooter icon="i-lucide-lock">
      {{ requests.some(r => r.suggested) ? 'Prefilled by Knecht. Stored encrypted.' : 'Stored encrypted. Never part of the chat.' }}
    </KInsetFooter>
  </KInset>
</template>
