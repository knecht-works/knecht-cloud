<script setup lang="ts">
import { computed, ref } from 'vue'
import { frameworkMeta } from '~/utils/dashboard'
import KStartSessionModal from '~/components/KStartSessionModal.vue'
import KStepIcon from '~/components/KStepIcon.vue'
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
    <div class="flex min-h-10 items-center justify-between gap-4">
      <div class="flex min-w-0 items-center gap-3">
        <span
          v-if="project.favicon"
          class="grid size-10 flex-none place-items-center rounded-lg border border-default bg-(--surface-accented)"
        >
          <img
            :src="project.favicon"
            alt=""
            class="size-5 object-contain"
          >
        </span>
        <KStepIcon
          v-else
          icon="i-lucide-box"
          :color="fw.color"
          :size="40"
          :radius="8"
        />
        <UTooltip :text="project.fullName">
          <h1 class="min-w-0 text-2xl font-semibold tracking-tight text-highlighted">
            <NuxtLink
              :to="`/projects/${project.id}`"
              class="-mx-1.5 block truncate rounded-md px-1.5 ring-inset"
              :class="section && 'text-dimmed transition-colors hover:text-muted'"
            >
              {{ repoName }}
            </NuxtLink>
          </h1>
        </UTooltip>
        <span
          v-if="section"
          class="flex flex-none items-center gap-3 text-2xl font-semibold tracking-tight text-highlighted"
        >
          <span class="text-dimmed">\</span>
          <UDropdownMenu
            :items="sections"
            :content="{ align: 'start' }"
          >
            <button
              type="button"
              class="-mx-1.5 flex items-center gap-1.5 rounded-md px-1.5 ring-inset"
            >
              {{ section.label }}
              <UIcon
                name="i-lucide-chevron-down"
                class="size-4 text-dimmed"
              />
            </button>
          </UDropdownMenu>
        </span>
      </div>

      <div class="flex flex-none items-center gap-2.5">
        <UTooltip text="Open on GitHub">
          <UButton
            size="lg"
            color="neutral"
            variant="ghost"
            icon="i-simple-icons-github"
            :to="project.repoUrl"
            target="_blank"
            :aria-label="`${project.fullName} on GitHub`"
          />
        </UTooltip>
        <UTooltip text="Open a session on this project, with or without a workflow">
          <UButton
            size="lg"
            color="primary"
            label="Start session"
            @click="startOpen = true"
          />
        </UTooltip>
        <KStartSessionModal
          v-model:open="startOpen"
          :project="project"
          @run-started="runId => emit('runStarted', runId)"
        />
      </div>
    </div>
  </div>
</template>
