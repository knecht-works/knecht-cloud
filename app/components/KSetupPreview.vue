<script setup lang="ts">
import { computed } from 'vue'
import type { EnvOverrides } from '#shared/utils/env-spec'
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'
import { lineDiff } from '#shared/utils/line-diff'
import type { ProjectSetup, SettingChange, SetupTarget } from '#shared/utils/setup'
import { useRunLog } from '~/composables/useRunLog'
import { setupTimeline, type SetupEvent } from '~/utils/setup-timeline'
import KDiffLines from '~/components/KDiffLines.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KEnvRequest from '~/components/KEnvRequest.vue'
import KInset from '~/components/KInset.vue'
import KLink from '~/components/KLink.vue'
import KPickTile from '~/components/KPickTile.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UIcon } from '#components'

const props = defineProps<{ setup: ProjectSetup }>()
const target = defineModel<SetupTarget>('target', { required: true })
const emit = defineEmits<{ changed: [] }>()

const working = computed(() => props.setup.status === 'working')
const log = useRunLog(() => working.value ? props.setup.runId : null)
const events = computed(() => setupTimeline(props.setup, log.value))

const ICON: Record<Exclude<SetupEvent['icon'], 'working'>, { name: string, class: string }> = {
  waiting: { name: 'i-lucide-circle-slash', class: 'text-dimmed' },
  failed: { name: 'i-lucide-circle-x', class: 'text-(--status-error)' },
  done: { name: 'i-lucide-circle-check', class: 'text-primary' },
  agent: { name: 'i-lucide-wrench', class: 'text-muted' },
}

const idleText = computed(() => {
  if (props.setup.envRequests.length) return 'Waiting for your value.'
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
const changes = computed(() => props.setup.changes.map(change => ({
  label: SETTING[change.key],
  lines: lineDiff(text(change.from), text(change.to)),
})))

const pullRequest = computed(() => {
  const pr = props.setup.pullRequest
  return pr && { ...pr, number: /\/(\d+)$/.exec(pr.url)?.[1] }
})

const TARGETS: { value: SetupTarget, label: string, hint: string, icon: string }[] = [
  { value: 'knecht', label: 'Knecht', hint: 'In the project settings', icon: 'i-lucide-settings' },
  { value: 'repo', label: 'Repo', hint: `Pull request with a ${REPO_CONFIG_FILE}`, icon: 'i-lucide-git-pull-request' },
]
</script>

<template>
  <div class="grid min-h-full grid-cols-1 gap-6 sm:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] sm:gap-8">
    <KPreviewBrowser
      class="max-sm:h-96 sm:sticky sm:top-0 sm:max-h-110"
      fill
      :class="{ 'max-sm:order-last': !working && !setup.preview.online }"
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
              v-if="i < events.length - 1 || pullRequest"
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
              class="k-mono text-xs leading-4.5 wrap-anywhere"
              :class="event.tone === 'error' ? 'line-clamp-4 text-(--status-error)' : 'truncate text-muted'"
              :title="event.detail"
            >
              {{ event.detail }}
            </p>
            <p
              v-if="event.message"
              class="line-clamp-4 text-default wrap-anywhere"
              :title="event.message"
            >
              {{ event.message }}
            </p>
          </div>
        </li>
        <li
          v-if="pullRequest"
          class="flex gap-2.5"
        >
          <span class="flex h-5 w-4 flex-none items-center">
            <UIcon
              name="i-lucide-git-pull-request"
              class="size-4 text-primary"
            />
          </span>
          <div class="min-w-0 flex-1 text-sm">
            <p class="font-medium text-highlighted">
              Knecht opened a pull request
            </p>
            <a
              :href="pullRequest.url"
              target="_blank"
              rel="noopener"
              class="my-1.5 flex min-w-0 items-center gap-2.5 rounded-md border border-default bg-elevated px-3 py-2 text-default transition-colors hover:border-accented"
            >
              <span
                v-if="pullRequest.number"
                class="flex-none tabular-nums text-muted"
              >#{{ pullRequest.number }}</span>
              <span class="min-w-0 flex-1 truncate">{{ pullRequest.title ?? 'Pull request' }}</span>
              <UIcon
                name="i-lucide-external-link"
                class="size-3.5 flex-none text-dimmed"
              />
            </a>
            <p class="text-sm text-muted">
              Until it is merged, new sessions fail the same way.
            </p>
          </div>
        </li>
      </ol>
      <KEnvRequest
        v-if="setup.envRequests.length"
        :session-id="setup.sessionId"
        :requests="setup.envRequests"
        @changed="emit('changed')"
      />
      <p
        v-else-if="setup.status === 'failed'"
        class="text-sm text-muted"
      >
        Go back, change the setup and test it again.
        <template v-if="unattended">
          <KLink to="/settings/agent">Add an AI key</KLink>
          and Knecht repairs this itself.
        </template>
      </p>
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
      <div
        v-if="setup.status === 'up' && !setup.configInRepo"
        class="flex flex-col gap-2"
      >
        <p
          id="setup-target"
          class="text-sm font-medium text-highlighted"
        >
          Keep the setup in
        </p>
        <div
          role="group"
          aria-labelledby="setup-target"
          class="flex flex-col gap-2"
        >
          <KPickTile
            v-for="option in TARGETS"
            :key="option.value"
            :label="option.label"
            :hint="option.hint"
            :icon="option.icon"
            :selected="target === option.value"
            :aria-pressed="target === option.value"
            @click="target = option.value"
          />
        </div>
      </div>
    </div>
  </div>
</template>
