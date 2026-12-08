<script setup lang="ts">
import { useSystemInfo } from '~/composables/useSystemInfo'
import { useFetch, $fetch, setInterval } from '#imports'
import { computed, ref } from 'vue'
import { timeAgo, type RunStatusMeta } from '~/utils/dashboard'
import KPanel from '~/components/KPanel.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import { UButton, UIcon } from '#components'

const { data, status, error, refresh } = useSystemInfo()

type ContainerStatus = NonNullable<typeof data.value>['hostContainers'][number]['status']
const CONTAINER_STATUS: Record<ContainerStatus, RunStatusMeta> = {
  running: { dot: 'primary', pulse: false, text: 'var(--text-primary)', label: 'Running' },
  healthy: { dot: 'primary', pulse: false, text: 'var(--text-primary)', label: 'Healthy' },
  starting: { dot: 'orange', pulse: false, text: 'var(--status-orange)', label: 'Starting' },
  restarting: { dot: 'orange', pulse: false, text: 'var(--status-orange)', label: 'Restarting' },
  unhealthy: { dot: 'error', pulse: false, text: 'var(--status-error)', label: 'Unhealthy' },
  paused: { dot: 'neutral', pulse: false, text: 'var(--text-muted)', label: 'Paused' },
}

const { data: changelog, status: changelogStatus } = useFetch('/api/system/releases', { lazy: true })
const newReleases = computed(() => changelog.value?.releases.filter(r => r.isNew) ?? [])
const FULL_CHANGELOG_URL = 'https://github.com/knecht-works/knecht-cloud/releases'

const expanded = ref<Record<string, boolean>>({})
function toggleRelease(tag: string) {
  expanded.value[tag] = !expanded.value[tag]
}

function changeCount(notes: string): string {
  const n = notesLines(notes).filter(l => l.kind === 'item' || l.kind === 'title').length
  return n === 1 ? '1 change' : `${n} changes`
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

const updating = ref(false)
const updateError = ref('')
const updateStale = ref(false)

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
  const poll = setInterval(async () => {
    try {
      const info = await $fetch('/api/system')
      if (info.version.current === target) {
        clearInterval(poll)
        location.reload()
      }
    }
    catch { /* container is restarting */ }
    if (Date.now() - startedAt > 2 * 60 * 1000) updateStale.value = true
  }, 5000)
}
</script>

<template>
  <KPanel
    title="Host · Sandbox"
    icon="i-lucide-server"
    accent="var(--primary)"
  >
    <template #action>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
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
        <dl class="mt-2 flex flex-col gap-1.5 text-sm tabular-nums">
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
        </dl>
      </div>
      <div class="lg:border-l lg:border-muted lg:pl-8">
        <h3 class="text-sm font-medium text-highlighted">
          Host containers <span class="font-normal tabular-nums text-muted">{{ data.hostContainers.length }}</span>
        </h3>
        <div class="mt-2 flex flex-col gap-1.5">
          <div
            v-for="c in data.hostContainers"
            :key="c.name"
            class="flex items-center justify-between gap-4"
          >
            <span class="truncate text-sm text-default">{{ c.name }}</span>
            <KStatusBadge :meta="CONTAINER_STATUS[c.status]" />
          </div>
          <span
            v-if="!data.hostContainers.length"
            class="text-sm text-muted"
          >None running.</span>
        </div>
      </div>

      <div class="border-t border-muted pt-5 lg:col-span-2">
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h3 class="text-sm font-medium text-highlighted">
            What's new
          </h3>
          <div class="flex items-center gap-4">
            <a
              :href="FULL_CHANGELOG_URL"
              target="_blank"
              rel="noopener"
              class="flex items-center gap-1 text-xs text-dimmed transition-colors hover:text-default"
            >
              Full changelog
              <UIcon
                name="i-lucide-arrow-up-right"
                class="size-3"
              />
            </a>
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
        <span
          v-if="updateError"
          class="mt-2 block text-xs text-error"
        >{{ updateError }}</span>
        <span
          v-if="updateStale"
          class="mt-2 block text-xs text-dimmed"
        >Still updating. Check `docker logs knecht-updater` on the server.</span>
        <div
          v-if="changelogStatus === 'pending'"
          class="mt-3 text-xs text-dimmed"
        >
          Loading changelog…
        </div>
        <div
          v-else-if="!newReleases.length"
          class="mt-3 text-xs text-dimmed"
        >
          Up to date. Nothing to install.
        </div>
        <div
          v-else
          class="mt-2 flex flex-col"
        >
          <div
            v-for="rel in newReleases"
            :key="rel.tag"
            class="border-b border-muted last:border-0"
          >
            <button
              type="button"
              class="group/row flex w-full cursor-pointer items-center gap-2.5 py-2.5 text-left"
              @click="toggleRelease(rel.tag)"
            >
              <UIcon
                name="i-lucide-chevron-right"
                class="size-3.5 flex-none text-dimmed transition-[transform,color] group-hover/row:text-primary"
                :class="expanded[rel.tag] && 'rotate-90'"
              />
              <span class="text-sm tabular-nums text-default transition-colors group-hover/row:text-highlighted">{{ rel.tag }}</span>
              <span class="text-xs text-muted">{{ timeAgo(rel.publishedAt) }}</span>
              <span class="ml-auto text-xs tabular-nums text-muted">{{ changeCount(rel.notes) }}</span>
            </button>
            <ul
              v-if="expanded[rel.tag]"
              class="flex flex-col gap-1.5 pb-3 pl-6"
            >
              <li
                v-for="(line, i) in notesLines(rel.notes)"
                :key="i"
                class="flex gap-2 leading-normal"
                :class="{
                  'mt-2 text-sm font-medium text-highlighted first:mt-0': line.kind === 'heading' || line.kind === 'title',
                  'max-w-prose text-xs text-muted': line.kind === 'item' || line.kind === 'text',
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
              <li
                v-if="!notesLines(rel.notes).length"
                class="text-xs text-dimmed"
              >
                No notes.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </KPanel>
</template>
