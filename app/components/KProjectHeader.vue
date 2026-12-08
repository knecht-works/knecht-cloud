<script setup lang="ts">
import { computed, ref } from 'vue'
import { frameworkMeta } from '~/utils/dashboard'
import KPageHeader from '~/components/KPageHeader.vue'
import KStartSessionModal from '~/components/KStartSessionModal.vue'
import { useRoute } from '#imports'
import { NuxtLink, UButton, UDropdownMenu, UIcon, UTooltip } from '#components'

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

const route = useRoute()
const sections = computed(() => {
  const base = `/projects/${props.project.id}`
  return [
    { label: 'Sessions', icon: 'i-lucide-messages-square', to: `${base}/sessions` },
    { label: 'Health', icon: 'i-lucide-heart-pulse', to: `${base}/health` },
    { label: 'Settings', icon: 'i-lucide-settings', to: `${base}/settings` },
  ].map(s => ({ ...s, active: route.path.startsWith(s.to) }))
})
const section = computed(() => sections.value.find(s => s.active))
</script>

<template>
  <div>
    <KPageHeader
      icon="i-lucide-box"
      :icon-color="fw.color"
      :favicon="project.favicon"
    >
      <h1 class="min-w-0 text-xl font-semibold leading-tight tracking-tight text-highlighted">
        <NuxtLink
          :to="`/projects/${project.id}`"
          class="-mx-1.5 block truncate rounded-md px-1.5 ring-inset"
          :class="section && 'text-muted transition-colors hover:text-default'"
        >
          {{ repoName }}
        </NuxtLink>
      </h1>
      <template v-if="section">
        <span
          aria-hidden="true"
          class="flex-none text-xl font-light leading-tight text-dimmed select-none"
        >/</span>
        <UDropdownMenu
          :items="sections"
          :content="{ align: 'start' }"
        >
          <button
            type="button"
            class="-mx-1.5 flex flex-none items-center gap-1.5 rounded-md px-1.5 text-xl font-semibold leading-tight tracking-tight text-highlighted transition-colors hover:bg-elevated ring-inset"
          >
            {{ section.label }}
            <UIcon
              name="i-lucide-chevron-down"
              class="size-4 text-dimmed"
            />
          </button>
        </UDropdownMenu>
      </template>

      <template #sub>
        <a
          :href="project.repoUrl"
          target="_blank"
          rel="noopener"
          class="inline-flex min-w-0 items-center gap-1.5 transition-colors hover:text-highlighted"
        >
          <UIcon
            name="i-simple-icons-github"
            class="size-3.5 flex-none text-dimmed"
          />
          <span class="truncate">{{ project.fullName }}</span>
        </a>
        <span class="inline-flex flex-none items-center gap-1">
          <UIcon
            name="i-lucide-git-branch"
            class="size-3.5 flex-none text-dimmed"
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
