<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from '#imports'
import { useKnechte } from '~/composables/useKnechte'
import { useKnechtField } from '~/composables/useKnechtField'
import KPanel from '~/components/KPanel.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'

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
    <WorkflowCodeEditor
      v-model="instructions.value"
      lang="markdown"
      aria-label="Instructions"
      placeholder="You review code changes. Read the full diff first, then …"
      class="px-2 py-1.5 [&_.prism-code-editor]:min-h-[calc(100dvh-13rem)]! [&_.prism-code-editor]:resize-none!"
    />
  </KPanel>
</template>
