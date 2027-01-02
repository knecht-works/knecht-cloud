<script setup lang="ts">
import { computed, ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import type { KnechtUse } from '~/composables/useKnechtUses'
import type { Knecht } from '~/composables/useKnechte'
import { invalidate } from '~/composables/useLiveTopics'
import { errMsg } from '~/utils/dashboard'
import KKnechtUses from '~/components/KKnechtUses.vue'
import KModal from '~/components/KModal.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  knecht: Knecht
  name: string
  uses: KnechtUse[]
}>()
const emit = defineEmits<{ refused: [message: string] }>()

const updatable = computed(() => props.uses.some(use => !use.synced))
const saving = ref<'all' | 'name'>()

async function rename(what: 'all' | 'name') {
  saving.value = what
  try {
    await $fetch(`/api/knechte/${props.knecht.id}`, { method: 'PATCH', body: { name: props.name, updateCalls: what === 'all' } })
    open.value = false
    await invalidate(liveTopics.knechte)
  }
  catch (e) {
    emit('refused', errMsg(e, 'Could not rename the Knecht.').replace('name: ', ''))
  }
  finally {
    saving.value = undefined
    open.value = false
  }
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="`Rename to @${name}?`"
    :description="uses.length
      ? `These prompts call @${knecht.name}.${updatable ? ' Update them too?' : ''}`
      : `No saved prompt calls @${knecht.name}.`"
  >
    <KKnechtUses
      v-if="uses.length"
      :uses="uses"
      boxed
      class="mb-4"
    />
    <p class="text-sm text-muted">
      Tickets and repositories keep @{{ knecht.name }}. There, it becomes plain text.
    </p>
    <template #footer>
      <UButton
        v-if="updatable"
        size="lg"
        color="neutral"
        variant="subtle"
        label="Only rename"
        :loading="saving === 'name'"
        :disabled="!!saving"
        @click="rename('name')"
      />
      <UButton
        size="lg"
        :label="updatable ? 'Rename and update' : 'Rename'"
        :loading="saving === 'all'"
        :disabled="!!saving"
        @click="rename('all')"
      />
    </template>
  </KModal>
</template>
