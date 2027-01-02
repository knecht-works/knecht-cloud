<script setup lang="ts">
import type { KnechtUse } from '~/composables/useKnechtUses'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KPanelRow from '~/components/KPanelRow.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KTableTitle from '~/components/KTableTitle.vue'
import { UIcon } from '#components'

const KINDS: Record<KnechtUse['kind'], { detail: string, icon: string }> = {
  workflow: { detail: 'Workflow', icon: 'i-lucide-workflow' },
  project: { detail: 'Project instructions', icon: 'i-lucide-box' },
  knecht: { detail: 'Knecht', icon: 'i-lucide-bot' },
  config: { detail: 'Global opencode config', icon: 'i-lucide-folder-cog' },
}

defineProps<{
  uses: KnechtUse[]
  boxed?: boolean
}>()
</script>

<template>
  <div :class="{ 'k-scrollbar-slim max-h-60 overflow-y-auto rounded-md border border-default': boxed }">
    <KPanelRow
      v-for="use in uses"
      :key="`${use.to} ${use.name}`"
      :to="use.to"
      :target="boxed ? '_blank' : undefined"
      :class="boxed ? 'px-3.5' : 'px-5'"
    >
      <KKnechtAvatar
        v-if="use.kind === 'knecht'"
        :avatar="use.avatar ?? null"
        class="size-9"
      />
      <KStepIcon
        v-else
        :icon="KINDS[use.kind].icon"
        color="var(--text-primary)"
        :size="36"
        :radius="9"
      />
      <KTableTitle
        :title="use.name"
        :description="use.synced ? 'Global config, from GitHub' : KINDS[use.kind].detail"
        class="flex-1"
      />
      <UIcon
        :name="boxed ? 'i-lucide-external-link' : 'i-lucide-arrow-right'"
        class="size-4 flex-none text-dimmed"
      />
    </KPanelRow>
  </div>
</template>
