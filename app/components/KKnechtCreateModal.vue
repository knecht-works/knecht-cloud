<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { $fetch, navigateTo } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { invalidate } from '~/composables/useLiveTopics'
import { errMsg } from '~/utils/dashboard'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KKnechtAvatarPicker from '~/components/KKnechtAvatarPicker.vue'
import KKnechtNameInput from '~/components/KKnechtNameInput.vue'
import KModal from '~/components/KModal.vue'
import { UButton, UFormField, UTextarea } from '#components'

const open = defineModel<boolean>('open', { required: true })

const empty = () => ({ name: '', description: '', avatar: null as string | null })
const values = reactive(empty())
const creating = ref(false)
const error = ref('')
const fieldError = (field: 'name' | 'description') => error.value.startsWith(`${field}: `) ? error.value.slice(field.length + 2) : undefined
watch(values, () => {
  error.value = ''
})
watch(open, (isOpen) => {
  if (isOpen) Object.assign(values, empty())
})

async function create() {
  creating.value = true
  error.value = ''
  try {
    const { id } = await $fetch('/api/knechte', { method: 'POST', body: values })
    await invalidate(liveTopics.knechte)
    open.value = false
    await navigateTo(`/knechte/${id}`)
  }
  catch (e) {
    error.value = errMsg(e, 'Could not create the Knecht.')
  }
  finally {
    creating.value = false
  }
}
</script>

<template>
  <KModal
    v-model:open="open"
    title="New Knecht"
    description="An agent with its own role, ready in every project."
  >
    <form
      id="new-knecht"
      class="flex flex-col gap-4"
      @submit.prevent="create"
    >
      <KKnechtAvatarPicker v-model="values.avatar" />
      <UFormField
        label="Name"
        :error="fieldError('name')"
        help="The name that chats and prompts use to call it."
      >
        <KKnechtNameInput
          v-model="values.name"
          autofocus
        />
      </UFormField>
      <UFormField
        label="Description"
        :error="fieldError('description')"
        help="When the main agent should hand work to this agent."
      >
        <UTextarea
          v-model="values.description"
          placeholder="Reviews code changes for bugs and risky migrations"
          :maxlength="300"
          :rows="2"
          autoresize
          class="w-full"
        />
      </UFormField>
      <KAlertBanner
        v-if="error && !fieldError('name') && !fieldError('description')"
        icon="i-lucide-circle-alert"
      >
        {{ error }}
      </KAlertBanner>
    </form>

    <template #footer>
      <UButton
        type="submit"
        form="new-knecht"
        label="Create Knecht"
        :loading="creating"
      />
    </template>
  </KModal>
</template>
