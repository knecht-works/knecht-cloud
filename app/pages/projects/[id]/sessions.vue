<script setup lang="ts">
import { liveTopics } from '#shared/utils/live-topics'
import { useRoute, navigateTo, $fetch } from '#imports'
import { useRuns } from '~/composables/useRuns'
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { groupRunsBySession } from '~/utils/dashboard'
import { invalidate } from '~/composables/useLiveTopics'
import { confirmKept } from '~/composables/useKeptFetch'
import KEmptyState from '~/components/KEmptyState.vue'
import KRunWorkspace from '~/components/KRunWorkspace.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSessionNav from '~/components/KSessionNav.vue'
import KSessionStatus from '~/components/KSessionStatus.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UIcon } from '#components'

const route = useRoute()
const id = Number(route.params.id)

const { data: runs } = await useRuns(id)

const projectRuns = computed(() => runs.value ?? [])

const RUNS_KEY = `runs:project:${id}`
// A link can name a session that is newer than the kept list.
if (route.query.session && !projectRuns.value.some(r => r.sessionId === Number(route.query.session))) await confirmKept(RUNS_KEY)

const sessionGroups = computed(() => groupRunsBySession(projectRuns.value))

// The selection is a ref, not a computed from the query, so a new run appearing
// changes the list but never what the workspace shows.
const offListRun = ref<(typeof projectRuns.value)[number] | null>(null)
const queryRun = Number(route.query.run)
if (Number.isInteger(queryRun) && !projectRuns.value.some(r => r.id === queryRun)) {
  const fetched = await $fetch(`/api/runs/${queryRun}`).catch(() => null)
  if (fetched && fetched.projectId === id) {
    const { steps, ...row } = fetched
    offListRun.value = row
  }
}

// Old links name a run (they sit in published PR bodies and agent comments); they open its session.
function sessionFromQuery(): number | null {
  const s = Number(route.query.session)
  if (sessionGroups.value.some(g => g.sessionId === s) || offListRun.value?.sessionId === s) return s
  const r = Number(route.query.run)
  return projectRuns.value.find(run => run.id === r)?.sessionId
    ?? (offListRun.value && offListRun.value.id === r ? offListRun.value.sessionId : null)
}

const defaultSessionId = () => projectRuns.value.find(r => r.sessionStatus !== 'closed')?.sessionId ?? null

const selectedSessionId = ref<number | null>(sessionFromQuery() ?? defaultSessionId())
const selectedGroup = computed(() =>
  sessionGroups.value.find(g => g.sessionId === selectedSessionId.value)
  ?? (offListRun.value?.sessionId === selectedSessionId.value
    ? { sessionId: offListRun.value.sessionId, objects: offListRun.value.objects, runs: [offListRun.value] }
    : null))
const selectedRun = computed(() => selectedGroup.value?.runs[0] ?? null)

const navOpen = ref(false)
watch(selectedSessionId, () => {
  navOpen.value = false
})

function selectSession(sessionId: number) {
  navigateTo({ query: { ...route.query, run: undefined, session: String(sessionId) } }, { replace: true })
}

function syncQuery() {
  const q = sessionFromQuery()
  if (route.query.run && q !== null) selectSession(q)
  else if ((route.query.run || route.query.session) && q === null)
    navigateTo({ query: { ...route.query, run: undefined, session: undefined } }, { replace: true })
}

onMounted(syncQuery)

// Picked from a kept list, the default can be an outdated one.
onMounted(async () => {
  await confirmKept(RUNS_KEY)
  if (sessionFromQuery() === null) selectedSessionId.value = defaultSessionId()
})

// The list starts below the project header and sticks once that scrolls away, so its height follows the scroll to keep the Settled bar on screen.
const STICKY_TOP = 8
const navColumn = ref<HTMLElement | null>(null)
const navHeight = ref<number | null>(null)
function fitNav() {
  if (!navColumn.value) return
  const top = Math.max(STICKY_TOP, navColumn.value.getBoundingClientRect().top)
  navHeight.value = window.innerHeight - top
}
onMounted(() => {
  fitNav()
  document.addEventListener('scroll', fitNav, { capture: true, passive: true })
  window.addEventListener('resize', fitNav)
})
onBeforeUnmount(() => {
  document.removeEventListener('scroll', fitNav, { capture: true })
  window.removeEventListener('resize', fitNav)
})

watch(() => [route.query.session, route.query.run], () => {
  const q = sessionFromQuery()
  if (q !== null) selectedSessionId.value = q
  syncQuery()
})

watch(runs, () => {
  if (selectedSessionId.value === offListRun.value?.sessionId) return
  if (selectedSessionId.value !== null && !sessionGroups.value.some(g => g.sessionId === selectedSessionId.value)) {
    selectedSessionId.value = defaultSessionId()
    navigateTo({ query: { ...route.query, run: undefined, session: undefined } }, { replace: true })
  }
})

// A slow switch shows the spinner, and then long enough that it never just flashes.
const SPINNER_DELAY = 400
const SPINNER_MIN = 600
const spinner = ref(false)
let pageMounted = false
let spinnerSince = 0
let showTimer: ReturnType<typeof setTimeout> | undefined
let hideTimer: ReturnType<typeof setTimeout> | undefined
// Entering the page waits on the previous one instead, so its first load never arms the spinner.
onMounted(() => {
  pageMounted = true
})
function onSwitchPending() {
  if (!pageMounted) return
  clearTimeout(hideTimer)
  if (spinner.value || showTimer) return
  showTimer = setTimeout(() => {
    showTimer = undefined
    spinnerSince = Date.now()
    spinner.value = true
  }, SPINNER_DELAY)
}
function onSwitchResolve() {
  clearTimeout(showTimer)
  showTimer = undefined
  if (!spinner.value) return
  hideTimer = setTimeout(() => {
    spinner.value = false
  }, Math.max(0, SPINNER_MIN - (Date.now() - spinnerSince)))
}
onBeforeUnmount(() => {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
})

async function onRunStarted(runId: number) {
  await invalidate(liveTopics.runs)
  await navigateTo({ query: { ...route.query, session: undefined, run: String(runId) } }, { replace: true })
}

async function onRunDeleted() {
  if (offListRun.value?.id === selectedRun.value?.id) offListRun.value = null
  await invalidate(liveTopics.runs)
}
</script>

<template>
  <div class="-mx-4 -mb-6 flex flex-col sm:-mx-6 lg:-mx-8 lg:-mb-7 lg:flex-row">
    <!-- Bleeds out of the page padding so the list sits flush against the app sidebar. -->
    <div
      ref="navColumn"
      class="flex-none lg:w-64"
      :class="navOpen ? 'border-b border-default lg:border-b-0' : ''"
    >
      <button
        v-if="projectRuns.length"
        type="button"
        class="mx-4 flex h-10 w-[calc(100%-2rem)] cursor-pointer items-center gap-2 rounded-md border border-default bg-default px-3 text-left text-sm font-medium text-highlighted sm:mx-6 sm:w-[calc(100%-3rem)] lg:hidden"
        :aria-expanded="navOpen"
        @click="navOpen = !navOpen"
      >
        All sessions
        <span class="ml-auto text-xs font-normal tabular-nums text-dimmed">{{ sessionGroups.length }}</span>
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 text-dimmed transition-transform"
          :class="navOpen ? 'rotate-180' : ''"
        />
      </button>
      <nav
        aria-label="Sessions"
        class="h-80 flex-col px-5 pt-2 lg:sticky lg:top-2 lg:flex lg:h-[var(--nav-h,calc(100dvh-0.5rem))] lg:pt-0"
        :class="navOpen ? 'flex' : 'hidden'"
        :style="navHeight ? { '--nav-h': `${navHeight}px` } : undefined"
      >
        <KEmptyState
          v-if="!projectRuns.length"
          class="px-3 py-2"
        >
          No sessions yet.
        </KEmptyState>
        <KSessionNav
          :groups="sessionGroups"
          :session-to="g => ({ query: { session: String(g.sessionId) } })"
          :selected-session-id="selectedSessionId"
          :show-done="route.query.done === '1'"
        />
      </nav>
    </div>

    <!-- invisible, not hidden: the session behind the spinner keeps its layout, so its chat can scroll to the end before it shows. -->
    <div
      class="relative flex min-w-0 flex-1 flex-col gap-4.5 px-4 pb-6 pt-4 sm:px-6 lg:px-8 lg:pb-7 lg:pt-0 lg:pl-1"
      :class="spinner ? 'invisible' : ''"
    >
      <div
        v-if="spinner"
        class="visible absolute inset-x-0 top-0 flex justify-center py-16"
      >
        <KSpinner class="size-5 text-dimmed" />
      </div>
      <!-- The previous session stays on screen until the next one is loaded. -->
      <Suspense
        suspensible
        @pending="onSwitchPending"
        @resolve="onSwitchResolve"
      >
        <KRunWorkspace
          v-if="selectedRun"
          :key="selectedRun.id"
          :run-id="selectedRun.id"
          :session-id="selectedRun.sessionId"
          :session-runs="selectedGroup!.runs"
          :group="selectedGroup!"
          @deleted="onRunDeleted"
          @started="onRunStarted"
          @changed="invalidate(liveTopics.runs)"
        >
          <template #status>
            <KSessionStatus
              v-if="selectedRun?.status === 'failed'"
              :run="selectedRun"
            />
          </template>
        </KRunWorkspace>
        <KPreviewBrowser
          v-else
          :session-id="0"
          :online="false"
        >
          <KEmptyState
            icon="i-lucide-monitor-off"
            class="p-0!"
          >
            No live preview yet. Start a workflow to boot the project, then preview it here.
          </KEmptyState>
        </KPreviewBrowser>
      </Suspense>
    </div>
  </div>
</template>
