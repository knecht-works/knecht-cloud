<script setup lang="ts">
import { passwordProblem } from '#shared/utils/account'
import { ref, useId, watch } from 'vue'
import { $fetch } from '#imports'
import { errMsg } from '~/utils/dashboard'
import KModal from '~/components/KModal.vue'
import KPasswordInput from '~/components/KPasswordInput.vue'
import { UFormField, UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
defineProps<{ hasPassword: boolean }>()
const emit = defineEmits<{ saved: [] }>()

const formId = useId()
const password = ref('')
const saving = ref(false)
const errors = ref<{ password?: string }>({})
watch(password, () => delete errors.value.password)
watch(open, (isOpen) => {
  if (!isOpen) return
  password.value = ''
  errors.value = {}
})

async function save() {
  errors.value = { password: passwordProblem(password.value) ?? undefined }
  if (errors.value.password) return
  saving.value = true
  try {
    await $fetch('/api/me/password', { method: 'POST', body: { password: password.value } })
    open.value = false
    emit('saved')
  }
  catch (e) {
    errors.value.password = errMsg(e, 'Could not save the password.')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="hasPassword ? 'Change password' : 'Set a password'"
    :description="hasPassword ? undefined : 'Then you can also sign in with your username and password.'"
  >
    <form
      :id="formId"
      @submit.prevent="save"
    >
      <UFormField
        label="New password"
        :error="errors.password"
      >
        <KPasswordInput
          v-model="password"
          autocomplete="new-password"
          placeholder="12+ characters, upper and lower case, a digit"
          autofocus
          class="w-full"
        />
      </UFormField>
    </form>
    <template #footer>
      <UButton
        size="lg"
        type="submit"
        :form="formId"
        label="Save password"
        :loading="saving"
      />
    </template>
  </KModal>
</template>
