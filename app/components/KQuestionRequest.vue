<script setup lang="ts">
import { ref } from 'vue'
import { $fetch } from '#imports'
import type { RequestOf } from '#shared/utils/agent-requests'
import { errMsg } from '~/utils/dashboard'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import { UButton, UFormField, UInput } from '#components'

const props = defineProps<{ sessionId: number, request: RequestOf<'question'> }>()
const emit = defineEmits<{ changed: [] }>()

const own = ref('')
const sending = ref<string | null>(null)
const error = ref('')
// An answered question is gone with the next load, so it stays busy until then.
async function answer(value: string) {
  if (!value || sending.value !== null) return
  sending.value = value
  error.value = ''
  try {
    await $fetch(`/api/sessions/${props.sessionId}/answers`, { method: 'POST', body: { answers: [{ id: props.request.id, value }] } })
  }
  catch (e) {
    error.value = errMsg(e, 'Could not send the answer. Try again.')
    sending.value = null
  }
  emit('changed')
}
</script>

<template>
  <KInset class="flex flex-col gap-3 text-sm">
    <p class="whitespace-pre-line text-default wrap-anywhere">
      {{ request.text }}
    </p>
    <div
      v-if="request.options.length"
      class="flex flex-wrap gap-2"
    >
      <UButton
        v-for="option in request.options"
        :key="option"
        :label="option"
        color="neutral"
        variant="subtle"
        size="sm"
        :loading="sending === option"
        :disabled="sending !== null && sending !== option"
        @click="answer(option)"
      />
    </div>
    <form @submit.prevent="answer(own.trim())">
      <UFormField :error="error || undefined">
        <div class="flex gap-2">
          <UInput
            v-model="own"
            class="flex-1"
            :aria-label="request.text"
            :placeholder="request.options.length ? 'Other answer' : 'Your answer'"
            :disabled="sending !== null"
          />
          <KIconButton
            type="submit"
            :color="own.trim() ? 'primary' : 'neutral'"
            icon="i-lucide-send"
            label="Send answer"
            :disabled="!own.trim() || (sending !== null && sending !== own.trim())"
            :loading="sending !== null && sending === own.trim()"
            size="md"
            variant="solid"
          />
        </div>
      </UFormField>
    </form>
  </KInset>
</template>
