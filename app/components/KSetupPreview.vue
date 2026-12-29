<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { AGENT_SETTINGS } from '#shared/utils/ai'
import type { EnvOverrides } from '#shared/utils/env-spec'
import { looksAtPage, setupActivity, type ProjectSetup } from '#shared/utils/setup'
import { useEventSource } from '~/composables/useEventSource'
import { useRunLog } from '~/composables/useRunLog'
import { useStickToBottom } from '~/composables/useStickToBottom'
import { setupTimeline, type SetupEvent } from '~/utils/setup-timeline'
import KAgentRequests from '~/components/KAgentRequests.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KLink from '~/components/KLink.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSetupResult from '~/components/KSetupResult.vue'
import KSpinner from '~/components/KSpinner.vue'
import KValueField from '~/components/KValueField.vue'
import { UButton, UIcon } from '#components'

const props = defineProps<{
  project: EnvOverrides & { id: number }
  setup: ProjectSetup
}>()
const emit = defineEmits<{ changed: [] }>()

const working = computed(() => props.setup.status === 'working')
const log = useRunLog(() => working.value ? props.setup.runId : null)
// Newer than what the setup was loaded with.
const doing = ref<{ turnId: number, text: string } | null>(null)
const events = computed(() => setupTimeline({
  ...props.setup,
  turns: props.setup.turns.map(turn => turn.id === doing.value?.turnId ? { ...turn, doing: doing.value.text } : turn),
}, log.value))

const looked = ref<number | null>(null)
useEventSource(() => working.value ? `/api/sessions/${props.setup.sessionId}/events` : null, {
  item: (e) => {
    const item = JSON.parse(e.data)
    if (looksAtPage(item)) looked.value = item.id
    const text = setupActivity(item)
    if (text) doing.value = { turnId: item.followupId, text }
  },
})
const ended = computed(() => props.setup.turns.filter(t => t.status === 'success' || t.status === 'failed').length)
const browser = useTemplateRef('browser')
watch([ended, looked], () => browser.value?.home())
// The page goes online with the first look at it, which no live topic announces.
watch(looked, () => emit('changed'))

const column = useTemplateRef<HTMLElement>('column')
const scroller = useTemplateRef<HTMLElement>('scroller')
const report = useTemplateRef<HTMLElement>('report')
const reportHeight = ref(0)
watchEffect((onCleanup) => {
  if (!report.value) return
  const observer = new ResizeObserver(([entry]) => reportHeight.value = entry!.contentRect.height)
  observer.observe(report.value)
  onCleanup(() => observer.disconnect())
})
// Follows what happens while Knecht works. What it asks and the result scroll themselves into view.
const { onScroll } = useStickToBottom(scroller, () => working.value && reportHeight.value)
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
  working: { title: 'Setting up your project', text: 'You can leave this page, Knecht keeps going.' },
  waiting: { title: 'Knecht needs your answer', text: 'It goes on as soon as you have answered.' },
  done: { title: 'Your project is set up', text: 'Look over the result, then finish the setup.' },
  stopped: { title: 'The setup stopped', text: 'Try again, or open the session to help Knecht.' },
}

const pullRequest = computed(() => {
  const pr = props.setup.pullRequest
  return pr && { ...pr, number: /\/(\d+)$/.exec(pr.url)?.[1] }
})
</script>

<template>
  <div class="grid grid-cols-1 gap-6 sm:h-full sm:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] sm:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    <KPreviewBrowser
      ref="browser"
      class="max-sm:h-96"
      fill
      :class="{ 'max-sm:hidden': !working && !setup.preview.online }"
      :session-id="setup.sessionId"
      :hosts="setup.preview.hosts"
      :online="setup.preview.online"
      :busy="setup.preview.busy ?? (working && !setup.preview.online ? 'booting' : null)"
    >
      <KEmptyState>
        The page is not running right now.
      </KEmptyState>
    </KPreviewBrowser>
    <div
      ref="column"
      class="flex min-h-0 min-w-0 flex-col"
    >
      <div class="flex flex-none flex-col gap-1 border-b border-muted pb-4">
        <h3 class="text-lg font-medium text-highlighted">
          {{ HEADLINE[setup.status].title }}
        </h3>
        <p class="text-sm text-muted">
          {{ HEADLINE[setup.status].text }}
        </p>
      </div>
      <div
        ref="scroller"
        class="k-scrollbar-slim min-h-0 flex-1 sm:-ms-1 sm:-me-3 sm:overflow-y-auto sm:ps-1 sm:pe-1.5 sm:[scrollbar-gutter:stable]"
        @scroll="onScroll"
      >
        <div
          ref="report"
          class="flex flex-col gap-4 pt-4"
        >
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
                  :class="event.icon === 'failed' ? 'line-clamp-4 text-(--status-error)' : 'truncate text-muted'"
                  :title="event.detail"
                >
                  <template
                    v-for="(part, at) in event.detail.split(AGENT_SETTINGS)"
                    :key="at"
                  >
                    <KLink
                      v-if="at"
                      to="/settings/agent"
                      highlighted
                    >{{ AGENT_SETTINGS }}</KLink>{{ part }}
                  </template>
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
            <KValueField
              icon="i-lucide-git-pull-request"
              :value="pullRequest.title ?? 'Pull request'"
              :detail="pullRequest.number && `#${pullRequest.number}`"
              class="w-full"
            >
              <KIconButton
                size="xs"
                icon="i-lucide-external-link"
                label="Open pull request"
                :to="pullRequest.url"
                target="_blank"
              />
            </KValueField>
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
      <div class="mt-4 grid flex-none auto-cols-fr grid-flow-col gap-2 border-t border-muted pt-4">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
