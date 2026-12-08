<script setup lang="ts">
import { computed, ref } from 'vue'
import { frameworkMeta } from '~/utils/dashboard'
import KPageHeader from '~/components/KPageHeader.vue'
import KSectionTitle from '~/components/KSectionTitle.vue'
import KStartSessionModal from '~/components/KStartSessionModal.vue'
import { UButton, UIcon, UTooltip } from '#components'

const props = defineProps<{
  project: {
    id: number
    fullName: string
    defaultBranch: string
    repoUrl: string
    framework?: string | null
    favicon?: string | null
  }
}>()

const emit = defineEmits<{ runStarted: [runId: number] }>()

const startOpen = ref(false)

const fw = computed(() => frameworkMeta(props.project.framework))
const repoName = computed(() => props.project.fullName.split('/').pop() ?? 'Project')

const sections = computed(() => {
  const base = `/projects/${props.project.id}`
  return [
    { label: 'Sessions', icon: 'i-lucide-messages-square', to: `${base}/sessions` },
    { label: 'Health', icon: 'i-lucide-heart-pulse', to: `${base}/health` },
    { label: 'Settings', icon: 'i-lucide-settings', to: `${base}/settings` },
  ]
})
</script>

<template>
  <div>
    <KPageHeader
      icon="i-lucide-box"
      :icon-color="fw.color"
      :favicon="project.favicon"
    >
      <KSectionTitle
        :label="repoName"
        :to="`/projects/${project.id}`"
        :sections="sections"
      />

      <template #sub>
        <a
          :href="project.repoUrl"
          target="_blank"
          rel="noopener"
          class="inline-flex min-w-0 items-center gap-1.5 transition-colors hover:text-highlighted"
        >
          <UIcon
            name="i-lucide-github"
            class="size-3.5 flex-none"
          />
          <span class="truncate">{{ project.fullName }}</span>
        </a>
        <span class="inline-flex flex-none items-center gap-1">
          <UIcon
            name="i-lucide-git-branch"
            class="size-3.5 flex-none"
          />
          {{ project.defaultBranch }}
        </span>
      </template>

      <template #actions>
        <UTooltip text="Open a session on this project, with or without a workflow">
          <UButton
            size="lg"
            color="primary"
            label="Start session"
            class="max-sm:flex-1 max-sm:justify-center"
            @click="startOpen = true"
          />
        </UTooltip>
      </template>
    </KPageHeader>

    <KStartSessionModal
      v-model:open="startOpen"
      :project="project"
      @run-started="runId => emit('runStarted', runId)"
    />
  </div>
</template>
