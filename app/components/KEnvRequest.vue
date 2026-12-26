<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { $fetch } from '#imports'
import type { EnvRequest } from '#shared/utils/env'
import { errMsg } from '~/utils/dashboard'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KSecretField from '~/components/KSecretField.vue'
import { UFormField, UIcon } from '#components'

const props = defineProps<{
  sessionId: number
  requests: EnvRequest[]
}>()

const emit = defineEmits<{
  changed: []
}>()

const values = reactive<Record<string, string>>({})
const errors = reactive<Record<string, string>>({})
const saving = ref<string | null>(null)

// A saved key stays busy until the session answers without it, or its empty field would flash up.
watch(() => props.requests, () => {
  saving.value = null
})

async function save(key: string) {
  const value = values[key]?.trim()
  if (!value || saving.value) return
  saving.value = key
  errors[key] = ''
  try {
    await $fetch(`/api/sessions/${props.sessionId}/env-values`, { method: 'POST', body: { values: [{ key, value }] } })
    values[key] = ''
  }
  catch (e) {
    errors[key] = errMsg(e, 'Could not save the value. Try again.')
    saving.value = null
  }
  emit('changed')
}
</script>

<template>
  <KInset class="flex flex-col gap-4">
    <form
      v-for="request in requests"
      :key="request.key"
      @submit.prevent="save(request.key)"
    >
      <UFormField
        :error="errors[request.key] || undefined"
      >
        <template #label>
          <span class="break-all">{{ request.key }}</span>
        </template>
        <template #help>
          <span class="wrap-anywhere">{{ request.reason }}</span>
        </template>
        <KSecretField
          :model-value="values[request.key] ?? ''"
          placeholder="Paste the value"
          :disabled="saving === request.key"
          :invalid="!!errors[request.key]"
          @update:model-value="values[request.key] = $event"
        >
          <KIconButton
            type="submit"
            :color="values[request.key]?.trim() ? 'primary' : 'neutral'"
            icon="i-lucide-save"
            label="Save value"
            :disabled="!values[request.key]?.trim() || (!!saving && saving !== request.key)"
            :loading="saving === request.key"
            size="md"
            variant="solid"
          />
        </KSecretField>
      </UFormField>
    </form>
    <p class="flex items-center gap-1.5 text-xs text-muted">
      <UIcon
        name="i-lucide-lock"
        class="size-3.5 flex-none"
      />
      Stored encrypted. Never part of the chat.
    </p>
  </KInset>
</template>
