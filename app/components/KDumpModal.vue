<script setup lang="ts" generic="T extends DumpProject">
import { useTemplateRef } from 'vue'
import type { DumpProject } from '~/composables/useProjectDump'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KModal from '~/components/KModal.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const project = defineModel<T | null | undefined>('project', { required: true })
const flow = useTemplateRef('flow')

async function run() {
  if (await flow.value?.run()) open.value = false
}
</script>

<template>
  <KModal
    v-model:open="open"
    title="Database dump"
    size="md"
    :min-height="620"
  >
    <KDumpFlow
      ref="flow"
      v-model:project="project"
      :active="open"
    />
    <template #footer>
      <span
        v-if="flow?.importing && !flow.selected.length"
        class="me-auto text-sm text-muted"
      >The import goes on if you close this.</span>
      <span
        v-else-if="flow?.canEmpty"
        class="me-auto text-sm tabular-nums text-muted"
      >{{ flow.summary }}</span>
      <UButton
        v-if="flow?.canEmpty && flow.selected.length"
        size="lg"
        color="primary"
        label="Empty tables"
        :loading="flow.emptying"
        @click="run"
      />
      <UButton
        v-else
        size="lg"
        color="neutral"
        variant="subtle"
        label="Close"
        @click="open = false"
      />
    </template>
  </KModal>
</template>
