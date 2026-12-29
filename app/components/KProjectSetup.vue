<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { fromRepoConfig, projectEnv, type EnvOverrides } from '#shared/utils/env-spec'
import { liveTopics } from '#shared/utils/live-topics'
import { sessionWorkspacePath } from '#shared/utils/routes'
import type { ProjectSetup } from '#shared/utils/setup'
import { $fetch, useFetch, useToast } from '#imports'
import { invalidate, onLiveTopics, useLiveTopics } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KIconButton from '~/components/KIconButton.vue'
import KPanel from '~/components/KPanel.vue'
import KSetupPreview from '~/components/KSetupPreview.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'

const props = defineProps<{ project: InternalApi['/api/projects/:id']['get'] }>()
const id = props.project.id

const key = `project-setup:${id}`
const { data: setup, status, refresh } = useFetch<ProjectSetup | null>(`/api/projects/${id}/setup`, { key, lazy: true })
useLiveTopics(key, [liveTopics.project(id)])
onLiveTopics(() => setup.value ? [liveTopics.session(setup.value.sessionId)] : [], () => refresh())

// The panel ends where the page does, so only what Knecht reports scrolls.
const frame = useTemplateRef<HTMLElement>('frame')
const height = ref<number | null>(null)
let observer: ResizeObserver | undefined
function fit() {
  const page = frame.value?.closest('main')
  const card = frame.value?.closest<HTMLElement>('.k-card')
  if (!frame.value || !page?.firstElementChild || !card) return
  const below = Number.parseFloat(getComputedStyle(page.firstElementChild).paddingBottom)
  const top = card.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop
  height.value = page.clientHeight - top - below - (card.offsetHeight - frame.value.offsetHeight)
}
onMounted(() => {
  const page = frame.value?.closest('main')
  if (!page?.firstElementChild) return
  observer = new ResizeObserver(fit)
  observer.observe(page)
  observer.observe(page.firstElementChild)
})
onBeforeUnmount(() => observer?.disconnect())

const toast = useToast()
const toastError = useToastError()
const busy = ref<'start' | 'finish' | 'skip' | null>(null)
async function attempt(action: NonNullable<typeof busy.value>, failed: string, work: () => Promise<unknown>) {
  busy.value = action
  try {
    await work()
  }
  catch (e) {
    toastError(failed, e)
  }
  finally {
    busy.value = null
  }
}

const start = () => attempt('start', 'Failed to start the setup', async () => {
  await $fetch(`/api/projects/${id}/setup`, { method: 'POST', body: {} })
  await refresh()
})

const finish = () => attempt('finish', 'Failed to finish the setup', async () => {
  const found = setup.value!.settings
  // What the repository sets in its own knecht.yaml stays there.
  const env = projectEnv({ ...props.project, ...found })
  const settings = Object.fromEntries(Object.entries(found).filter(([name]) => !fromRepoConfig(env[name as keyof EnvOverrides])))
  await $fetch(`/api/projects/${id}/setup/save`, { method: 'POST', body: settings })
  await invalidate(liveTopics.projects, liveTopics.project(id))
  toast.add({
    title: `${props.project.name} is set up`,
    description: 'Knecht is ready for its first task.',
    color: 'success',
  })
})

const skip = () => attempt('skip', 'Failed to skip the setup', async () => {
  await $fetch(`/api/projects/${id}/setup`, { method: 'DELETE' })
  await invalidate(liveTopics.projects, liveTopics.project(id))
})

const confirming = ref(false)
async function confirmSkip() {
  await skip()
  confirming.value = false
}
</script>

<template>
  <KPanel
    title="Setup"
    icon="i-lucide-wand-sparkles"
    :pad="0"
  >
    <template #action>
      <KIconButton
        v-if="setup?.status === 'stopped'"
        icon="i-lucide-rotate-ccw"
        label="Try again"
        :loading="busy === 'start'"
        :disabled="!!busy"
        @click="start"
      />
      <KIconButton
        icon="i-lucide-x"
        label="Skip setup"
        class="-me-2"
        :loading="busy === 'skip'"
        :disabled="!!busy"
        @click="confirming = true"
      />
    </template>
    <div
      ref="frame"
      class="flex flex-col gap-5 p-5 sm:h-(--setup-h) sm:min-h-120"
      :style="height ? { '--setup-h': `${height}px` } : undefined"
    >
      <div
        v-if="setup"
        class="min-h-0 flex-1"
      >
        <KSetupPreview
          :project="project"
          :setup="setup"
          @changed="refresh()"
        >
          <template #actions>
            <UButton
              label="Open session"
              color="neutral"
              variant="subtle"
              block
              :to="sessionWorkspacePath(id, setup.sessionId)"
            />
            <UButton
              v-if="setup.status === 'done'"
              label="Finish setup"
              color="primary"
              block
              :loading="busy === 'finish'"
              :disabled="!!busy"
              @click="finish"
            />
          </template>
        </KSetupPreview>
      </div>
      <template v-else>
        <div class="grid flex-1 place-items-center">
          <KSpinner
            v-if="status === 'pending'"
            class="my-16 size-5 text-dimmed"
          />
          <KEmptyState
            v-else
            icon="i-lucide-wand-sparkles"
          >
            Knecht has not started to set up this project yet. It boots the project, finds its settings and shows you the running site.
          </KEmptyState>
        </div>
        <UButton
          label="Start setup"
          color="primary"
          class="flex-none self-end"
          :loading="busy === 'start'"
          :disabled="!!busy || status === 'pending'"
          @click="start"
        />
      </template>
    </div>
    <KConfirmModal
      v-model:open="confirming"
      title="Skip the setup?"
      description="This project cannot be set up again."
      detail="Knecht stops if it is still working, and what it has found is not saved. The project keeps the settings you entered, and the session stays open."
      confirm-label="Skip setup"
      :loading="busy === 'skip'"
      @confirm="confirmSkip"
    />
  </KPanel>
</template>
