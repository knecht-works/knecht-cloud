<script setup lang="ts">
import { useToastError } from '~/composables/useToastError'
import { useToast, $fetch } from '#imports'
import { ref, computed, watch } from 'vue'
import { copyText } from '~/utils/clipboard'
import KSessionTerminal from '~/components/KSessionTerminal.vue'
import KModal from '~/components/KModal.vue'
import KSegmented from '~/components/KSegmented.vue'
import { UButton } from '#components'

interface SshInfo { services: string[], sshCommands: Record<string, string> | null }

const props = defineProps<{ sessionId: number }>()
const open = defineModel<boolean>('open', { required: true })

const toastError = useToastError()
const toast = useToast()
const terminalService = ref('web')
const sshInfo = ref<SshInfo | null>(null)
const terminalServices = computed(() => sshInfo.value?.services ?? [])

watch(open, async (isOpen) => {
  if (!isOpen) return
  terminalService.value = 'web'
  try {
    sshInfo.value = await $fetch<SshInfo>(`/api/sessions/${props.sessionId}/ssh`)
  }
  catch {
    sshInfo.value = { services: ['web'], sshCommands: null }
  }
})

async function copySshCommand() {
  const command = sshInfo.value?.sshCommands?.[terminalService.value]
  if (!command) return
  try {
    await copyText(command)
    toast.add({ title: 'Command copied', color: 'success' })
  }
  catch (e) {
    toastError('Could not copy', e)
  }
}
</script>

<template>
  <KModal
    v-model:open="open"
    title="Terminal"
    description="A shell inside the session's environment. Files and databases you touch here are the preview's."
    size="lg"
  >
    <template #default>
      <div class="space-y-4">
        <div v-if="terminalServices.length > 1">
          <span class="k-label">Container</span>
          <KSegmented
            v-model="terminalService"
            :options="terminalServices.map(s => ({ value: s, label: s }))"
            class="mt-2 w-fit"
          />
        </div>
        <KSessionTerminal
          v-if="open"
          :key="terminalService"
          :session-id="sessionId"
          :service="terminalService"
        />
      </div>
    </template>
    <template
      v-if="sshInfo?.sshCommands"
      #footer
    >
      <div class="flex w-full items-center justify-between gap-2">
        <span class="text-sm text-dimmed">Prefer your own terminal?</span>
        <UButton
          color="neutral"
          variant="subtle"
          size="xs"
          label="Copy SSH command"
          @click="copySshCommand"
        />
      </div>
    </template>
  </KModal>
</template>
