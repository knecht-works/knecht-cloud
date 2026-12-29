<script setup lang="ts">
import { computed } from 'vue'
import type { NextStep } from '~/utils/next-steps'
import KIconButton from '~/components/KIconButton.vue'
import KPanel from '~/components/KPanel.vue'
import { UButton, UIcon } from '#components'

const props = defineProps<{ projectId: number, steps: NextStep[], addingWorkflow: boolean }>()
const emit = defineEmits<{ dismiss: [], startSession: [], addWorkflow: [] }>()

const next = computed(() => props.steps.find(step => !step.done)?.id)

const ACTIONS: Record<NextStep['id'], { label: string, to?: (projectId: number) => string }> = {
  merge: { label: 'Open pull request' },
  task: { label: 'Start session' },
  tracker: { label: 'Connect', to: projectId => `/projects/${projectId}/settings/integrations` },
  security: { label: 'Add workflow' },
}

function act(id: NextStep['id']) {
  if (id === 'task') emit('startSession')
  if (id === 'security') emit('addWorkflow')
}
</script>

<template>
  <KPanel
    title="Next steps"
    icon="i-lucide-list-checks"
    :pad="0"
  >
    <template #action>
      <KIconButton
        icon="i-lucide-x"
        label="Dismiss"
        class="-me-2"
        @click="$emit('dismiss')"
      />
    </template>
    <ol>
      <li
        v-for="step in steps"
        :key="step.id"
        class="flex items-start gap-3 border-b border-muted px-5 py-3 last:border-b-0"
      >
        <UIcon
          :name="step.done ? 'i-lucide-circle-check' : 'i-lucide-circle'"
          class="mt-0.5 size-4 flex-none"
          :class="step.done ? 'text-primary' : 'text-dimmed'"
          role="img"
          :aria-label="step.done ? 'Done' : 'Open'"
        />
        <div class="min-w-0 flex-1 text-sm">
          <p :class="step.done ? 'text-muted' : 'text-highlighted'">
            {{ step.title }}
          </p>
          <p
            v-if="!step.done"
            class="text-muted"
          >
            {{ step.text }}
          </p>
        </div>
        <UButton
          v-if="!step.done"
          size="sm"
          color="neutral"
          :variant="step.id === next ? 'solid' : 'subtle'"
          :label="ACTIONS[step.id].label"
          :to="step.href ?? ACTIONS[step.id].to?.(projectId)"
          :target="step.href ? '_blank' : undefined"
          :loading="step.id === 'security' && addingWorkflow"
          class="flex-none self-center"
          @click="act(step.id)"
        />
      </li>
    </ol>
  </KPanel>
</template>
