<script setup lang="ts">
import { useSystemInfo } from '~/composables/useSystemInfo'
import { useFetch, $fetch, setInterval } from '#imports'
import { computed, onUnmounted, ref } from 'vue'
import { timeAgo, type RunStatusMeta } from '~/utils/dashboard'
import { formatBytes } from '#shared/utils/bytes'
import KEmptyState from '~/components/KEmptyState.vue'
import KPanel from '~/components/KPanel.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KTable from '~/components/KTable.vue'
import KTableRow from '~/components/KTableRow.vue'
import KIconButton from '~/components/KIconButton.vue'
import { UButton } from '#components'

const { data, status, error, refresh } = useSystemInfo()

type ContainerStatus = NonNullable<typeof data.value>['hostContainers'][number]['status']
const CONTAINER_STATUS: Record<ContainerStatus, RunStatusMeta> = {
  running: { dot: 'primary', text: 'var(--text-primary)', label: 'Running' },
  healthy: { dot: 'primary', text: 'var(--text-primary)', label: 'Healthy' },
  starting: { dot: 'orange', text: 'var(--status-orange)', label: 'Starting' },
  restarting: { dot: 'orange', text: 'var(--status-orange)', label: 'Restarting' },
  unhealthy: { dot: 'error', text: 'var(--status-error)', label: 'Unhealthy' },
  paused: { dot: 'neutral', text: 'var(--text-muted)', label: 'Paused' },
}

const { data: changelog, status: changelogStatus } = useFetch('/api/system/releases', { lazy: true })
const FULL_CHANGELOG_URL = 'https://github.com/knecht-works/knecht-cloud/releases'

const expanded = ref<Record<string, boolean>>({})
function toggleRelease(tag: string) {
  expanded.value[tag] = !expanded.value[tag]
}

type NoteLine = { text: string, kind: 'heading' | 'title' | 'item' | 'text' | 'image' }

const LEGACY_HEADINGS: Record<string, string> = { 'Breaking:': 'Breaking changes', 'New:': 'New', 'Fixed:': 'Fixed' }

function withoutEmoji(heading: string): string {
  return heading.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')
}

function notesLines(notes: string): NoteLine[] {
  return notes
    .split('\n')
    .map(line => line.trim().replaceAll('**', '').replaceAll('`', ''))
    .filter(line => line && !/^full changelog/i.test(line))
    .map((line): NoteLine => {
      const image = line.match(/^<img\b[^>]*\ssrc="([^"]+)"[^>]*>$/) ?? line.match(/^!\[[^\]]*\]\(([^)\s]+)\)$/)
      if (image) return { text: image[1]!, kind: 'image' }
      if (/^## /.test(line)) return { text: withoutEmoji(line.slice(3)), kind: 'heading' }
      if (LEGACY_HEADINGS[line]) return { text: LEGACY_HEADINGS[line], kind: 'heading' }
      if (/^### /.test(line)) return { text: line.slice(4), kind: 'title' }
      if (/^[-*] /.test(line)) return { text: line.slice(2), kind: 'item' }
      return { text: line, kind: 'text' }
    })
    .filter(line => !(line.kind === 'heading' && line.text === 'Highlights'))
}

const COLUMNS = [
  { key: 'version', label: 'Version' },
  { key: 'released', label: 'Released', end: true, class: 'hidden @lg:block' },
  { key: 'changes', label: 'Changes', end: true },
  { key: 'toggle' },
]
const GRID = 'grid grid-cols-[minmax(0,1fr)_4rem_1rem] items-center gap-x-3 @lg:grid-cols-[minmax(0,1fr)_6rem_4rem_1rem] @lg:gap-x-6'

const newReleases = computed(() => (changelog.value?.releases.filter(r => r.isNew) ?? []).map((rel) => {
  const lines = notesLines(rel.notes)
  const changes = lines.filter(l => l.kind === 'item' || l.kind === 'title')
  return { ...rel, lines, changes: changes.length, preview: changes[0]?.text ?? 'No notes.' }
}))

const updating = ref(false)
const updateError = ref('')
const updateStale = ref(false)
let updatePoll: ReturnType<typeof setInterval> | undefined

onUnmounted(() => {
  if (updatePoll) clearInterval(updatePoll)
})

async function runUpdate() {
  const target = data.value?.version.latest
  if (!target || updating.value) return
  updating.value = true
  updateError.value = ''
  try {
    await $fetch('/api/system/update', { method: 'POST' })
  }
  catch (err) {
    updating.value = false
    updateError.value = (err as { data?: { message?: string } }).data?.message || 'Update failed to start.'
    return
  }
  const startedAt = Date.now()
  if (updatePoll) clearInterval(updatePoll)
  updatePoll = setInterval(async () => {
    try {
      const info = await $fetch('/api/system')
      if (info.version.current === target) {
        clearInterval(updatePoll)
        updatePoll = undefined
        location.reload()
      }
    }
    catch { /* container is restarting */ }
    if (Date.now() - startedAt > 2 * 60 * 1000) updateStale.value = true
  }, 5000)
}
</script>

<template>
  <div>
    <KPanel
      title="Host · Sandbox"
      icon="i-lucide-server"
      accent="var(--primary)"
    >
      <template #action>
        <KIconButton
          size="xs"
          label="Refresh"
          icon="i-lucide-refresh-cw"
          :loading="status === 'pending'"
          @click="refresh()"
        />
      </template>

      <div
        v-if="status === 'pending'"
        class="text-xs text-dimmed"
      >
        Loading system info…
      </div>
      <div
        v-else-if="error"
        class="text-xs text-error"
      >
        {{ error.message }}
      </div>
      <div
        v-else-if="data"
        class="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-2"
      >
        <div>
          <h3 class="text-sm font-medium text-highlighted">
            System
          </h3>
          <dl class="mt-4 flex flex-col gap-1.5 text-sm tabular-nums">
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                knecht
              </dt>
              <dd class="text-default">
                {{ data.version.current }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                docker
              </dt>
              <dd class="text-default">
                {{ data.dockerVersion }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                ddev
              </dt>
              <dd :class="data.ddevVersion ? 'text-default' : 'text-error'">
                {{ data.ddevVersion ?? 'missing' }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                cpu
              </dt>
              <dd class="text-default">
                {{ data.host.cpus }} {{ data.host.cpus === 1 ? 'core' : 'cores' }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                swap
              </dt>
              <dd :class="data.host.swapBytes ? 'text-default' : 'text-(--status-amber)'">
                {{ data.host.swapBytes ? formatBytes(data.host.swapBytes) : 'none' }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                kernel
              </dt>
              <dd class="text-default">
                {{ data.host.kernel }}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">
                up since
              </dt>
              <dd class="text-default">
                {{ timeAgo(data.host.startedAt) }}
              </dd>
            </div>
          </dl>
        </div>
        <div class="lg:border-l lg:border-muted lg:pl-8">
          <h3 class="text-sm font-medium text-highlighted">
            Host containers <span class="font-normal tabular-nums text-muted ml-0.5">{{ data.hostContainers.length }}</span>
          </h3>
          <div class="mt-4 flex flex-col gap-1.5">
            <div
              v-for="c in data.hostContainers"
              :key="c.name"
              class="flex items-center justify-between gap-4"
            >
              <span class="truncate text-sm text-default">{{ c.name }}</span>
              <KStatusBadge :meta="CONTAINER_STATUS[c.status]" />
            </div>
            <KEmptyState v-if="!data.hostContainers.length">
              None running.
            </KEmptyState>
          </div>
        </div>
      </div>
    </KPanel>

    <section
      v-if="data"
      class="@container mt-6"
    >
      <div class="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <h2 class="text-lg font-medium text-highlighted">
          What's new
        </h2>
        <div class="flex items-center gap-2.5">
          <UButton
            :to="FULL_CHANGELOG_URL"
            target="_blank"
            label="Full changelog"
            color="neutral"
            variant="subtle"
            size="lg"
          />
          <UButton
            v-if="data.version.updateAvailable"
            size="lg"
            color="primary"
            :loading="updating"
            @click="runUpdate()"
          >
            {{ updating ? `Updating to ${data.version.latest}…` : `Update to ${data.version.latest}` }}
          </UButton>
        </div>
      </div>
      <p
        v-if="updateError"
        class="mb-3 text-xs text-error"
      >
        {{ updateError }}
      </p>
      <p
        v-if="updateStale"
        class="mb-3 text-xs text-muted"
      >
        Still updating. Check `docker logs knecht-updater` on the server.
      </p>
      <p
        v-if="changelogStatus === 'pending'"
        class="text-sm text-muted"
      >
        Loading changelog…
      </p>
      <KEmptyState v-else-if="!newReleases.length">
        Up to date. Nothing to install.
      </KEmptyState>
      <KTable
        v-else
        :columns="COLUMNS"
        :grid="GRID"
      >
        <KTableRow
          v-for="rel in newReleases"
          :key="rel.tag"
          :grid="GRID"
          :open="!!expanded[rel.tag]"
          @toggle="toggleRelease(rel.tag)"
        >
          <span class="min-w-0">
            <span class="block truncate text-sm font-medium tabular-nums text-highlighted">{{ rel.tag }}</span>
            <span class="mt-0.5 block truncate text-xs text-dimmed">{{ rel.preview }}</span>
          </span>
          <span class="hidden text-right text-sm tabular-nums text-muted @lg:block">{{ timeAgo(rel.publishedAt) }}</span>
          <span class="text-right text-sm tabular-nums text-default">{{ rel.changes }}</span>
          <template #expanded>
            <ul class="flex flex-col gap-1.5 px-2.5 py-1.5">
              <li
                v-for="(line, i) in rel.lines"
                :key="i"
                class="flex gap-2 leading-normal"
                :class="{
                  'mt-2 text-base font-medium text-highlighted first:mt-0': line.kind === 'heading' || line.kind === 'title',
                  'max-w-4xl text-sm text-muted': line.kind === 'item' || line.kind === 'text',
                }"
              >
                <span
                  v-if="line.kind === 'item'"
                  class="flex-none text-dimmed"
                >·</span>
                <img
                  v-if="line.kind === 'image'"
                  :src="line.text"
                  alt=""
                  loading="lazy"
                  class="my-1 w-full max-w-prose rounded-md border border-muted"
                >
                <span
                  v-else
                  class="min-w-0 break-words"
                >{{ line.text }}</span>
              </li>
              <li v-if="!rel.lines.length">
                <KEmptyState>
                  No notes.
                </KEmptyState>
              </li>
            </ul>
          </template>
        </KTableRow>
      </KTable>
    </section>
  </div>
</template>
