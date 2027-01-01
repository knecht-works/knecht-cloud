<script setup lang="ts">
import { computed, ref } from 'vue'
import { $fetch, navigateTo, useRoute } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtField } from '~/composables/useKnechtField'
import { invalidate } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KKnechtAvatarPicker from '~/components/KKnechtAvatarPicker.vue'
import KKnechtNameInput from '~/components/KKnechtNameInput.vue'
import KPanel from '~/components/KPanel.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import { UButton, UFormField, UTextarea } from '#components'

const id = Number(useRoute().params.id)
const toastError = useToastError()

const { data: knechte } = await useKnechte()
const knecht = computed(() => knechte.value.find(k => k.id === id))

const avatar = useKnechtField(knecht, 'avatar', 0)
const name = useKnechtField(knecht, 'name', 0)
const description = useKnechtField(knecht, 'description')
const saveState = computed(() => {
  const states = [avatar.state, name.state, description.state]
  return (['error', 'saving', 'saved'] as const).find(state => states.includes(state)) ?? 'idle'
})

const confirming = ref(false)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await $fetch(`/api/knechte/${id}`, { method: 'DELETE' })
    await navigateTo('/knechte')
    await invalidate(liveTopics.knechte)
  }
  catch (e) {
    toastError('Could not delete the Knecht', e)
  }
  finally {
    deleting.value = false
  }
}
</script>

<template>
  <div
    v-if="knecht"
    class="flex flex-col gap-4.5"
  >
    <KPanel
      title="General"
      icon="i-lucide-bot"
    >
      <template #action>
        <KSaveStatus :state="saveState" />
      </template>
      <KSettingRow
        label="Avatar"
        hint="How the Knecht looks in lists and sessions."
      >
        <KKnechtAvatarPicker
          v-model="avatar.value"
        />
      </KSettingRow>
      <KSettingRow
        label="Name"
        :hint="`Call it with @${knecht.name}.`"
      >
        <UFormField :error="name.error || undefined">
          <KKnechtNameInput
            v-model.lazy="name.value"
            aria-label="Name"
          />
        </UFormField>
      </KSettingRow>
      <KSettingRow
        label="Description"
        hint="When the agent should hand work to this Knecht."
      >
        <UFormField :error="description.error || undefined">
          <UTextarea
            v-model="description.value"
            aria-label="Description"
            :maxlength="300"
            :rows="2"
            autoresize
            class="w-full"
          />
        </UFormField>
      </KSettingRow>
    </KPanel>
    <KPanel
      title="Danger zone"
      icon="i-lucide-triangle-alert"
      accent="var(--status-error)"
    >
      <KSettingRow
        label="Delete Knecht"
        :hint="`Removes @${knecht.name} from each project and workflow.`"
      >
        <UButton
          size="lg"
          color="error"
          label="Delete"
          @click="confirming = true"
        />
      </KSettingRow>
    </KPanel>

    <KConfirmModal
      v-model:open="confirming"
      :title="`Delete @${knecht.name}?`"
      description="This removes it from every project."
      :detail="`Prompts that still mention @${knecht.name} go to the agent as plain text.`"
      :loading="deleting"
      @confirm="remove"
    />
  </div>
</template>
