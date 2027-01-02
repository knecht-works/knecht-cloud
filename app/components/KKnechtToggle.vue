<script setup lang="ts">
import { ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import KToggle from '~/components/KToggle.vue'
import { invalidate } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import { UTooltip } from '#components'

const props = defineProps<{
  id: number
  name: string
  enabled: boolean
}>()

const saving = ref(false)
const toastError = useToastError()

async function toggle() {
  if (saving.value) return
  saving.value = true
  const enabled = !props.enabled
  try {
    await $fetch(`/api/knechte/${props.id}`, { method: 'PATCH', body: { enabled } })
    await invalidate(liveTopics.knechte)
  }
  catch (e) {
    toastError(`Could not turn @${props.name} ${enabled ? 'on' : 'off'}`, e)
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UTooltip :text="enabled ? 'Agents can call it, click to turn off' : 'Agents can’t call it, click to turn on'">
    <KToggle
      :active="enabled"
      :aria-label="`Agents can call @${name}`"
      @toggle="toggle"
    />
  </UTooltip>
</template>
