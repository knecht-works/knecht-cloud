<script setup lang="ts">
import { computed } from 'vue'
import { useProject } from '~/composables/useProjects'
import { useStartSession } from '~/composables/useStartSession'
import { frameworkMeta } from '~/utils/dashboard'
import KPageHeader from '~/components/KPageHeader.vue'
import KSectionTitle from '~/components/KSectionTitle.vue'
import KStartSessionModal from '~/components/KStartSessionModal.vue'
import { UButton, UIcon, UTooltip } from '#components'

const props = defineProps<{ projectId: number }>()

const emit = defineEmits<{ sessionStarted: [sessionId: number] }>()

const startOpen = useStartSession(props.projectId)

const { data: project } = await useProject(props.projectId)

const fw = computed(() => frameworkMeta(project.value?.framework))
const repoName = computed(() => project.value?.fullName.split('/').pop() ?? 'Project')

const sections = computed(() => {
  const base = `/projects/${props.projectId}`
  return [
    { label: 'Sessions', icon: 'i-lucide-messages-square', to: `${base}/sessions` },
    { label: 'Health', icon: 'i-lucide-heart-pulse', to: `${base}/health` },
    { label: 'Settings', icon: 'i-lucide-settings', to: `${base}/settings` },
  ]
})
</script>

<template>
  <div v-if="project">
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
      @session-started="sessionId => emit('sessionStarted', sessionId)"
    />
  </div>
</template>
