<script setup lang="ts" generic="T extends DumpProject">
import { computed } from 'vue'
import type { EnvOverrides } from '#shared/utils/env-spec'
import { lineDiff } from '#shared/utils/line-diff'
import type { ProjectSetup, SettingChange } from '#shared/utils/setup'
import type { DumpProject } from '~/composables/useProjectDump'
import { useRunLog } from '~/composables/useRunLog'
import { setupTimeline, type SetupEvent } from '~/utils/setup-timeline'
import KDiffLines from '~/components/KDiffLines.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KEnvRequest from '~/components/KEnvRequest.vue'
import KInset from '~/components/KInset.vue'
import KLink from '~/components/KLink.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSetupQuestion from '~/components/KSetupQuestion.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UIcon } from '#components'

const props = defineProps<{ setup: ProjectSetup, busy: boolean }>()
const project = defineModel<T | null>('project', { required: true })
const emit = defineEmits<{ changed: [], boot: [] }>()

const working = computed(() => props.setup.status === 'working')
const log = useRunLog(() => working.value ? props.setup.runId : null)
const events = computed(() => setupTimeline(props.setup, log.value))

const ICON: Record<Exclude<SetupEvent['icon'], 'working'>, { name: string, class: string }> = {
  waiting: { name: 'i-lucide-circle-slash', class: 'text-dimmed' },
  failed: { name: 'i-lucide-circle-x', class: 'text-(--status-error)' },
  done: { name: 'i-lucide-circle-check', class: 'text-primary' },
  agent: { name: 'i-lucide-wrench', class: 'text-muted' },
}

const open = computed(() => props.setup.envRequests.length + props.setup.questions.length)

const idleText = computed(() => {
  if (open.value) return 'Waiting for your answer.'
  if (props.setup.status === 'up') return 'The preview is stopped. Open the session to start it again.'
  return 'The preview did not boot.'
})
// Without an AI key nobody looked into the failure.
const unattended = computed(() => {
  const last = props.setup.attempts.at(-1)
  return props.setup.status === 'failed' && !props.setup.error && !!last && !last.message && !last.error
})

const SETTING: Record<keyof EnvOverrides, string> = {
  bootCommands: 'Boot commands',
  devServer: 'Dev server',
  previewPort: 'Dev server port',
  phpVersion: 'PHP',
  nodeVersion: 'Node',
  packageManager: 'Package manager',
  database: 'Database',
  sharedFolders: 'Persistent folders',
  urlMode: 'Base URLs',
}
const text = (value: SettingChange['from']) => value == null ? '' : Array.isArray(value) ? value.join('\n') : String(value)
// Until the setup is up or gave up, the settings still change and would push away what happens.
const changes = computed(() => working.value || open.value
  ? []
  : props.setup.changes.map(change => ({
      label: SETTING[change.key],
      lines: lineDiff(text(change.from), text(change.to)),
    })))

const pullRequest = computed(() => {
  const pr = props.setup.pullRequest
  return pr && { ...pr, number: /\/(\d+)$/.exec(pr.url)?.[1] }
})
</script>

<template>
  <div class="grid min-h-full grid-cols-1 gap-6 sm:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] sm:gap-8">
    <KPreviewBrowser
      class="max-sm:h-96 sm:sticky sm:top-0 sm:max-h-[100cqh]"
      fill
      :class="{ 'max-sm:hidden': !working && !setup.preview.online && setup.status !== 'up' }"
      :session-id="setup.sessionId"
      :hosts="setup.preview.hosts"
      :online="setup.preview.online"
      :busy="setup.preview.busy ?? (working && !setup.preview.online ? 'booting' : null)"
    >
      <KEmptyState>{{ idleText }}</KEmptyState>
    </KPreviewBrowser>
    <div class="flex min-w-0 flex-col gap-4">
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
          <div class="min-w-0 flex-1 pb-3.5 text-sm">
            <p
              v-if="event.title"
              class="font-medium text-highlighted"
            >
              {{ event.title }}
            </p>
            <p
              v-if="event.detail"
              class="k-mono wrap-anywhere"
              :class="event.tone === 'error' ? 'line-clamp-4 text-(--status-error)' : 'truncate text-xs leading-4.5 text-muted'"
              :title="event.detail"
            >
              {{ event.detail }}
            </p>
            <p
              v-if="event.message"
              class="text-default wrap-anywhere"
            >
              {{ event.message }}
            </p>
          </div>
        </li>
      </ol>
      <KInset
        v-for="change in changes"
        :key="change.label"
        flush
      >
        <p class="border-b border-muted px-3 py-1.5 text-xs text-muted">
          {{ change.label }}
        </p>
        <KDiffLines :lines="change.lines" />
      </KInset>
      <KInset
        v-if="pullRequest"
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
          Until it is merged, new sessions fail the same way.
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
      <KEnvRequest
        v-if="setup.envRequests.length"
        :session-id="setup.sessionId"
        :requests="setup.envRequests"
        @changed="emit('changed')"
      />
      <KSetupQuestion
        v-for="question in setup.questions"
        :key="question.id"
        v-model:project="project"
        :question="question"
        :busy="busy"
        :blocked="open > 1"
        @changed="emit('changed')"
        @boot="emit('boot')"
      />
      <p
        v-if="setup.status === 'failed' && !open"
        class="text-sm text-muted"
      >
        Go back, change the setup and test it again.
        <template v-if="unattended">
          <KLink to="/settings/agent">Add an AI key</KLink>
          and Knecht repairs this itself.
        </template>
      </p>
    </div>
  </div>
</template>
