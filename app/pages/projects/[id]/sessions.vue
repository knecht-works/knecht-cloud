<script setup lang="ts">
import { useRoute, navigateTo, useNuxtApp, useRequestFetch } from '#imports'
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { sessionsKey, useSessions } from '~/composables/useSessions'
import { confirmKept } from '~/composables/useKeptFetch'
import KEmptyState from '~/components/KEmptyState.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'
import KSessionMissing from '~/components/KSessionMissing.vue'
import KSessionNav from '~/components/KSessionNav.vue'
import KSessionWorkspace from '~/components/KSessionWorkspace.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UIcon } from '#components'

const route = useRoute()
const id = Number(route.params.id)

const { data: sessions } = await useSessions(id)

// A ref, not a computed from the list, so a new session appearing never changes what the workspace shows.
const selected = ref<number | 'missing' | null>(null)
const requestFetch = useRequestFetch()
const nuxtApp = useNuxtApp()

function selectDefault() {
  selected.value = sessions.value.find(s => s.status !== 'closed')?.id ?? null
}

function openSession(sessionId: number) {
  return navigateTo({ query: { ...route.query, run: undefined, session: String(sessionId) } }, { replace: true })
}

function queryId(value: unknown): number | null {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

async function selectFromQuery() {
  const { session, run } = route.query
  if (session) {
    selected.value = queryId(session) ?? 'missing'
  }
  else if (run) {
    // Old links name a run (they sit in published PR bodies and agent comments); they open its session.
    const runId = queryId(run)
    const found = runId && await requestFetch<{ sessionId: number }>(`/api/runs/${runId}`).catch(() => null)
    if (route.query.run !== run) return
    selected.value = found ? found.sessionId : 'missing'
    if (found) await nuxtApp.runWithContext(() => openSession(found.sessionId))
  }
  else {
    selectDefault()
  }
}
await selectFromQuery()
watch(() => [route.query.session, route.query.run], selectFromQuery)

// Picked from a kept list, the default can be an outdated one.
onMounted(async () => {
  if (route.query.session || route.query.run) return
  await confirmKept(sessionsKey(id))
  if (!route.query.session && !route.query.run) selectDefault()
})

async function onDeleted() {
  sessions.value = sessions.value.filter(s => s.id !== selected.value)
  await navigateTo({ query: { ...route.query, run: undefined, session: undefined } }, { replace: true })
  selectDefault()
}

const navOpen = ref(false)
watch(selected, () => {
  navOpen.value = false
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
        v-if="sessions.length"
        type="button"
        class="mx-4 flex h-10 w-[calc(100%-2rem)] cursor-pointer items-center gap-2 rounded-md border border-default bg-default px-3 text-left text-sm font-medium text-highlighted sm:mx-6 sm:w-[calc(100%-3rem)] lg:hidden"
        :aria-expanded="navOpen"
        @click="navOpen = !navOpen"
      >
        All sessions
        <span class="ml-auto text-xs font-normal tabular-nums text-dimmed">{{ sessions.length }}</span>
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
          v-if="!sessions.length"
          class="px-3 py-2"
        >
          No sessions yet.
        </KEmptyState>
        <KSessionNav
          :sessions="sessions"
          :session-to="s => ({ query: { session: String(s.id) } })"
          :selected-session-id="selected === 'missing' ? null : selected"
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
        <KSessionMissing
          v-if="selected === 'missing'"
          :project-id="id"
        />
        <KSessionWorkspace
          v-else-if="selected"
          :key="selected"
          :session-id="selected"
          :project-id="id"
          @deleted="onDeleted"
          @opened="openSession"
        />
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
