<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from '#imports'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtField } from '~/composables/useKnechtField'
import KPromptField from '~/components/KPromptField.vue'
import KPanel from '~/components/KPanel.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'

const id = Number(useRoute().params.id)

const { data: knechte } = await useKnechte()
const instructions = useKnechtField(computed(() => knechte.value.find(k => k.id === id)), 'instructions')
</script>

<template>
  <KPanel
    title="Instructions"
    icon="i-lucide-scroll-text"
    :pad="0"
  >
    <template #action>
      <KSaveStatus
        :state="instructions.state"
        :error-text="instructions.error"
      />
    </template>
    <KPromptField
      v-model="instructions.value"
      label="Instructions"
      no-commands
      placeholder="You review code changes. Read the full diff first, then …"
      content-class="min-h-[calc(100dvh-13rem)] px-4.5 py-3.5"
    />
  </KPanel>
</template>
