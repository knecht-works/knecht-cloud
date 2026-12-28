<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import type { EnvOverrides } from '#shared/utils/env-spec'
import { looksAtPage, setupActivity, type ProjectSetup } from '#shared/utils/setup'
import { useEventSource } from '~/composables/useEventSource'
import { useRunLog } from '~/composables/useRunLog'
import { setupTimeline, type SetupEvent } from '~/utils/setup-timeline'
import KAgentRequests from '~/components/KAgentRequests.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KInset from '~/components/KInset.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSetupResult from '~/components/KSetupResult.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UIcon } from '#components'

const props = defineProps<{
  project: EnvOverrides & { id: number }
  setup: ProjectSetup
}>()
defineEmits<{ changed: [] }>()

const FOLLOW_MS = 3000
const working = computed(() => props.setup.status === 'working')
const log = useRunLog(() => working.value ? props.setup.runId : null)
// Newer than what the setup was loaded with.
const doing = ref<{ turnId: number, text: string } | null>(null)
const events = computed(() => setupTimeline({
  ...props.setup,
  turns: props.setup.turns.map(turn => turn.id === doing.value?.turnId ? { ...turn, doing: doing.value.text } : turn),
}, log.value))

// Until the agent looks at the page itself, it follows what the agent does, so the user watches a broken page come up.
const looked = ref<number | null>(null)
const done = ref<number | null>(null)
useEventSource(() => working.value ? `/api/sessions/${props.setup.sessionId}/events` : null, {
  item: (e) => {
    const item = JSON.parse(e.data)
    if (looksAtPage(item)) looked.value = item.id
    else if (item.status === 'completed' && ['execute', 'edit'].includes(item.kind)) done.value = item.id
    const text = setupActivity(item)
    if (text) doing.value = { turnId: item.followupId, text }
  },
})
const ended = computed(() => props.setup.turns.filter(t => t.status === 'success' || t.status === 'failed').length)
const browser = useTemplateRef('browser')
watch([ended, looked], () => browser.value?.home())
let next: ReturnType<typeof setTimeout> | undefined
watch(done, () => {
  if (props.setup.preview.opened || looked.value !== null) return
  next ??= setTimeout(() => {
    next = undefined
    browser.value?.home()
  }, FOLLOW_MS)
})
onUnmounted(() => clearTimeout(next))

const column = useTemplateRef<HTMLElement>('column')
const asked = useTemplateRef('asked')
const works = useTemplateRef('works')
function showOutcome() {
  if (props.setup.status === 'waiting') asked.value?.$el.scrollIntoView({ block: 'start' })
  else if (props.setup.status === 'done') works.value?.$el.scrollIntoView({ block: 'center' })
  else if (props.setup.status !== 'working') column.value?.scrollIntoView({ block: 'start' })
}
onMounted(showOutcome)
watch(() => props.setup.status, showOutcome, { flush: 'post' })

const ICON: Record<Exclude<SetupEvent['icon'], 'working'>, { name: string, class: string }> = {
  cancelled: { name: 'i-lucide-circle-slash', class: 'text-dimmed' },
  failed: { name: 'i-lucide-circle-x', class: 'text-(--status-error)' },
  done: { name: 'i-lucide-circle-check', class: 'text-primary' },
  agent: { name: 'i-lucide-wrench', class: 'text-muted' },
}

const HEADLINE: Record<ProjectSetup['status'], { title: string, text: string }> = {
  working: { title: 'Setting up your project', text: 'This takes a few minutes. You can close this window, Knecht keeps going.' },
  waiting: { title: 'Knecht needs your answer', text: 'It goes on as soon as you have answered.' },
  done: { title: 'Your project is set up', text: 'Look over the result, then finish the setup.' },
  stopped: { title: 'The setup stopped', text: 'Go back and test again, or open the session and tell Knecht what to do.' },
}

const IDLE: Record<Exclude<ProjectSetup['status'], 'working'>, string> = {
  waiting: 'Waiting for your answer.',
  done: 'The preview is stopped.',
  stopped: 'The preview is not running.',
}

const pullRequest = computed(() => {
  const pr = props.setup.pullRequest
  return pr && { ...pr, number: /\/(\d+)$/.exec(pr.url)?.[1] }
})
</script>

<template>
  <div class="grid min-h-full grid-cols-1 gap-6 sm:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    <KPreviewBrowser
      ref="browser"
      class="max-sm:h-96 sm:sticky sm:top-0 sm:max-h-[100cqh]"
      fill
      :class="{ 'max-sm:hidden': !working && !setup.preview.online }"
      :session-id="setup.sessionId"
      :hosts="setup.preview.hosts"
      :online="setup.preview.online"
      :busy="setup.preview.busy ?? (working && !setup.preview.online ? 'booting' : null)"
    >
      <KEmptyState v-if="setup.status !== 'working'">
        {{ IDLE[setup.status] }}
      </KEmptyState>
    </KPreviewBrowser>
    <div
      ref="column"
      class="flex min-w-0 flex-col gap-4"
    >
      <div class="flex flex-col gap-1 border-b border-muted pb-4">
        <h3 class="text-lg font-medium text-highlighted">
          {{ HEADLINE[setup.status].title }}
        </h3>
        <p class="text-sm text-muted">
          {{ HEADLINE[setup.status].text }}
        </p>
      </div>
      <ol
        aria-label="What happened"
        aria-live="polite"
      >
        <li
          v-for="(event, i) in events"
          :key="event.id"
          class="flex gap-2.5"
        >
          <span class="flex w-4 flex-none flex-col items-center gap-1">
            <span class="flex h-5 items-center">
              <KSpinner
                v-if="event.icon === 'working'"
                class="size-4 text-muted"
              />
              <UIcon
                v-else
                :name="ICON[event.icon].name"
                class="size-4"
                :class="ICON[event.icon].class"
              />
            </span>
            <span
              v-if="i < events.length - 1"
              class="w-px flex-1 bg-(--border-default)"
            />
          </span>
          <div
            class="min-w-0 flex-1 text-sm"
            :class="{ 'pb-3.5': i < events.length - 1 }"
          >
            <p
              v-if="event.title"
              class="text-highlighted"
            >
              {{ event.title }}
            </p>
            <p
              v-if="event.message"
              class="line-clamp-3 text-highlighted wrap-anywhere"
              :title="event.message"
            >
              {{ event.message }}
            </p>
            <p
              v-if="event.detail"
              class="text-xs leading-4.5 wrap-anywhere"
              :class="event.icon === 'failed' ? 'k-mono line-clamp-4 text-(--status-error)' : 'truncate text-muted'"
              :title="event.detail"
            >
              {{ event.detail }}
            </p>
          </div>
        </li>
      </ol>
      <KAlertBanner
        v-if="setup.status === 'done'"
        ref="works"
        role="status"
        tone="success"
        icon="i-lucide-circle-check"
      >
        Everything works. A fresh boot shows this page.
      </KAlertBanner>
      <KInset
        v-if="pullRequest && !working"
        class="flex flex-col items-start gap-3 text-sm"
      >
        <KInset
          as="a"
          flush
          :href="pullRequest.url"
          target="_blank"
          rel="noopener"
          class="flex h-9 w-full items-center gap-2 px-3 text-muted transition-colors hover:border-accented"
        >
          <UIcon
            name="i-lucide-git-pull-request"
            class="size-4 flex-none text-primary"
          />
          <span
            class="min-w-0 flex-1 truncate"
            :title="pullRequest.title ?? undefined"
          >{{ pullRequest.title ?? 'Pull request' }}</span>
          <span
            v-if="pullRequest.number"
            class="flex-none text-xs tabular-nums text-dimmed"
          >#{{ pullRequest.number }}</span>
          <UIcon
            name="i-lucide-external-link"
            class="size-3.5 flex-none text-dimmed"
          />
        </KInset>
        <p class="text-muted">
          New sessions boot once it is merged.
        </p>
        <UButton
          label="Merge pull request"
          color="neutral"
          variant="subtle"
          size="sm"
          :to="pullRequest.url"
          target="_blank"
        />
      </KInset>
      <KSetupResult
        v-if="setup.status === 'done'"
        :tested="project"
        :found="setup.settings"
      />
      <KAgentRequests
        v-if="setup.requests.length"
        ref="asked"
        :session-id="setup.sessionId"
        :project-id="project.id"
        :requests="setup.requests"
        @changed="$emit('changed')"
      />
    </div>
  </div>
</template>
