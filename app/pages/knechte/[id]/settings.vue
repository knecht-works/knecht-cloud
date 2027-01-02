<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { $fetch, navigateTo, useRoute } from '#imports'
import { KNECHT_NAME_RE, KNECHT_NAME_RULE } from '#shared/utils/knecht'
import { liveTopics } from '#shared/utils/live-topics'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtField } from '~/composables/useKnechtField'
import { useKnechtUses } from '~/composables/useKnechtUses'
import { invalidate } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KIconButton from '~/components/KIconButton.vue'
import KKnechtAvatarPicker from '~/components/KKnechtAvatarPicker.vue'
import KKnechtNameInput from '~/components/KKnechtNameInput.vue'
import KKnechtRenameModal from '~/components/KKnechtRenameModal.vue'
import KKnechtUses from '~/components/KKnechtUses.vue'
import KPanel from '~/components/KPanel.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import { UButton, UFormField, USwitch, UTextarea } from '#components'

const id = Number(useRoute().params.id)
const toastError = useToastError()

const { data: knechte } = await useKnechte()
const knecht = computed(() => knechte.value.find(k => k.id === id))

const avatar = useKnechtField(knecht, 'avatar', 0)
const description = useKnechtField(knecht, 'description')
const autoMemory = useKnechtField(knecht, 'autoMemory', 0)
const saveState = computed(() => {
  const states = [avatar.state, description.state, autoMemory.state]
  return (['error', 'saving', 'saved'] as const).find(state => states.includes(state)) ?? 'idle'
})

const { data: uses } = await useKnechtUses()
const usedIn = computed(() => uses.value[id] ?? [])

const name = ref(knecht.value?.name ?? '')
const nameChanged = computed(() => name.value.trim() !== knecht.value?.name)
const nameError = ref('')
const renaming = ref(false)
watch(() => knecht.value?.name, (stored) => {
  name.value = stored ?? ''
})
watch(name, () => {
  nameError.value = ''
})
function askToRename() {
  if (!KNECHT_NAME_RE.test(name.value.trim())) nameError.value = KNECHT_NAME_RULE
  else if (nameChanged.value) renaming.value = true
}

const confirming = ref(false)
const deleteDetail = computed(() => `${usedIn.value.length
  ? 'In these prompts and anywhere else,'
  : 'No saved prompt calls it, but tickets or repositories might. There,'
} @${knecht.value?.name} becomes plain text.`)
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
        hint="The name that chats and prompts use to call it."
      >
        <form
          class="flex items-start gap-2"
          @submit.prevent="askToRename"
        >
          <UFormField
            :error="nameError || undefined"
            class="min-w-0 flex-1"
          >
            <KKnechtNameInput
              v-model="name"
              aria-label="Name"
            />
          </UFormField>
          <KIconButton
            type="submit"
            icon="i-lucide-save"
            label="Save name"
            size="md"
            variant="solid"
            :color="nameChanged ? 'primary' : 'neutral'"
            :disabled="!nameChanged"
          />
        </form>
      </KSettingRow>
      <KSettingRow
        label="Description"
        hint="When the main agent should hand work to this agent."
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
      <KSettingRow
        label="Automatic memory"
        hint="Agents add, edit and delete notes as they learn."
      >
        <USwitch
          v-model="autoMemory.value"
          aria-label="Automatic memory"
        />
      </KSettingRow>
    </KPanel>
    <KPanel
      title="Danger zone"
      icon="i-lucide-triangle-alert"
      accent="var(--status-error)"
    >
      <KSettingRow
        label="Delete Knecht"
        :hint="`Projects and workflows can no longer call @${knecht.name}.`"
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
      description="Projects and workflows can no longer call it, and its memory is gone."
      :detail="deleteDetail"
      :loading="deleting"
      @confirm="remove"
    >
      <KKnechtUses
        v-if="usedIn.length"
        :uses="usedIn"
        boxed
        class="mb-4"
      />
    </KConfirmModal>
    <KKnechtRenameModal
      v-model:open="renaming"
      :knecht="knecht"
      :name="name.trim()"
      :uses="usedIn"
      @refused="nameError = $event"
    />
  </div>
</template>
