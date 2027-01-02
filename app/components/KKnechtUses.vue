<script setup lang="ts">
import type { KnechtUse } from '~/composables/useKnechtUses'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KTableTitle from '~/components/KTableTitle.vue'
import { NuxtLink, UIcon } from '#components'

const KINDS: Record<KnechtUse['kind'], { detail: string, icon: string }> = {
  workflow: { detail: 'Workflow', icon: 'i-lucide-workflow' },
  project: { detail: 'Project instructions', icon: 'i-lucide-box' },
  knecht: { detail: 'Instructions', icon: 'i-lucide-bot' },
  config: { detail: 'Global opencode config', icon: 'i-lucide-folder-cog' },
}

defineProps<{
  uses: KnechtUse[]
  boxed?: boolean
}>()
</script>

<template>
  <div :class="{ 'k-scrollbar-slim max-h-60 overflow-y-auto rounded-md border border-default': boxed }">
    <NuxtLink
      v-for="use in uses"
      :key="`${use.to} ${use.name}`"
      :to="use.to"
      :target="boxed ? '_blank' : undefined"
      class="flex items-center gap-3 border-b border-muted py-3 transition-colors last:border-b-0 hover:bg-elevated"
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
    </NuxtLink>
  </div>
</template>
