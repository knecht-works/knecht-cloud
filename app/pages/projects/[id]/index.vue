<script setup lang="ts">
import { previewHostname } from '#shared/utils/preview-host'
import { formatDatabase, projectEnv } from '#shared/utils/env-spec'
import { useCookie, useNuxtApp, useRoute, useRequestURL, navigateTo } from '#imports'
import { useProject } from '~/composables/useProjects'
import { useRunStats, useRunStatsBy } from '~/composables/useRuns'
import { useSessions } from '~/composables/useSessions'
import { useProjectSecurity, useSecurityFix } from '~/composables/useProjectSecurity'
import { computed, ref } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { sessionObjectMeta, frameworkMeta, timeAgo, triggerMeta } from '~/utils/dashboard'
import { nextSteps } from '~/utils/next-steps'
import { previewOnline, sessionBranch, sessionOrigin, sessionPrs, sessionRun, sessionStatusLine, sessionStatusMeta, sessionTicket, sessionTitle, type SessionView } from '~/utils/session'
import { integrationUi } from '~/utils/integrations'
import { useWorkflows, useTriggers } from '~/composables/useWorkflows'
import { useStartRun } from '~/composables/useStartRun'
import { useStartSession } from '~/composables/useStartSession'
import KEmptyState from '~/components/KEmptyState.vue'
import KPanel from '~/components/KPanel.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KProjectNextSteps from '~/components/KProjectNextSteps.vue'
import KProjectSetup from '~/components/KProjectSetup.vue'
import KSecurityTeaser from '~/components/KSecurityTeaser.vue'
import KRunSparkline from '~/components/KRunSparkline.vue'
import KRunStatsText from '~/components/KRunStatsText.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UIcon, NuxtLink, UButton, UTooltip } from '#components'

const route = useRoute()
const id = Number(route.params.id)
const sessionsPath = `/projects/${id}/sessions`

// Links from before the Sessions tab sit in published PR bodies and agent comments.
if (route.query.run || route.query.session) {
  await navigateTo({ path: sessionsPath, query: route.query }, { replace: true })
}

// Awaited together: the page appears complete, after its slowest request instead of the sum of them.
const [{ data: project }, { data: liveSessions }, { data: security }, { data: workflowList }, { data: triggers }] = await Promise.all([
  useProject(id),
  useSessions(id),
  useProjectSecurity(id),
  useWorkflows(),
  useTriggers(),
  useRunStats(),
])

const { starting, start: startRun } = useStartRun(id)
const securityFix = useSecurityFix(id)
// Live topics list a new session before its page is open: the overview waits, so it does not shift on the way out.
const sessions = computed<SessionView[]>(shown => (shown && (starting.value || securityFix.busy.value) ? shown : liveSessions.value))

// Fades in once it is styled. A page from the server may have loaded it before anything listens.
const previewLoaded = ref(import.meta.server || !!useNuxtApp().isHydrating)

const sessionTo = (s: { id: number }) => ({ path: sessionsPath, query: { session: String(s.id) } })

const fullTime = (at: string | number | Date | null | undefined) => (at ? new Date(at).toLocaleString() : undefined)

const activeSessions = computed(() => sessions.value.filter(s => s.status !== 'closed'))
const latest = computed<SessionView | null>(() => activeSessions.value[0] ?? sessions.value[0] ?? null)

const otherSessions = computed(() => activeSessions.value.filter(s => s.id !== latest.value?.id).map((s) => {
  const ticket = sessionTicket(s)
  const meta = ticket && sessionObjectMeta(ticket.integration, ticket.kind)
  return {
    session: s,
    icon: meta?.icon ?? 'i-lucide-messages-square',
    color: meta && !ticket!.closed ? meta.color : 'var(--text-dimmed)',
    detail: [meta && `${meta.prefix}${ticket!.key}`, sessionOrigin(s)].filter(Boolean).join(' · '),
    lastRunAt: s.runs[0]!.createdAt,
  }
}))
const doneSessions = computed(() => sessions.value.filter(s => s.id !== latest.value?.id).length - otherSessions.value.length)

const latestRun = computed(() => latest.value && sessionRun(latest.value))
const latestDiagnosis = computed(() => latest.value?.workState === 'failed' ? sessionRun(latest.value).failureDiagnosis : null)
const latestTicket = computed(() => {
  const o = latest.value && sessionTicket(latest.value)
  return o ? { ...o, meta: sessionObjectMeta(o.integration, o.kind) } : null
})
const latestFacts = computed(() => {
  const s = latest.value
  if (!s) return []
  const pr = sessionPrs(s)[0]
  const run = s.runs[0]!
  const ticket = latestTicket.value
  const facts: { label: string, text?: string | null, to?: RouteLocationRaw, href?: string, tip?: string }[] = [
    { label: ticket ? `${integrationUi(ticket.integration).label} ${ticket.meta.label}` : '', text: ticket && `${ticket.meta.prefix}${ticket.key}`, href: ticket?.url ?? undefined },
    { label: 'Last run in session', text: timeAgo(run.createdAt), to: sessionTo(s), tip: fullTime(run.createdAt) },
    { label: 'Branch', text: sessionBranch(s), to: sessionTo(s) },
    { label: 'Pull request', text: pr && `PR ${pr.ref}`.trim(), href: pr?.url },
  ]
  return facts.filter(f => f.text)
})

const reqUrl = useRequestURL()
const previewUrl = computed(() => {
  const s = latest.value
  return s && previewOnline(s) && !s.envTransition
    ? `${reqUrl.protocol}//${previewHostname(s.id, reqUrl.host)}/`
    : null
})

const statsByProject = useRunStatsBy('projectId')
const stats = computed(() => statsByProject.value.get(id))

const environmentFacts = computed(() => {
  const p = project.value
  if (!p) return []
  const fw = frameworkMeta(p.framework).label
  const e = p.ddevEnv
  const env = projectEnv(p)
  const ddev = env.source === 'ddev'
  return [
    { label: 'Framework', text: p.frameworkVersion ? `${fw} ${p.frameworkVersion}` : fw },
    { label: 'PHP', text: ddev ? e?.phpVersion : env.phpVersion.value },
    { label: 'Database', text: ddev ? e?.dbType && `${e.dbType}${e.dbVersion ? ` ${e.dbVersion}` : ''}` : env.database.value && formatDatabase(env.database.value) },
    { label: 'Node', text: ddev ? e?.nodeVersion : env.nodeVersion.value },
  ].filter(f => f.text)
})

// A schedule or manual trigger needs no object, so its workflow can be started right here.
const startsDirectly = (t: { source: string }) => t.source === 'schedule' || t.source === 'manual'
const securityFixable = computed(() => !!security.value?.plan?.closable.length)
const workflowRows = computed(() => (workflowList.value ?? []).filter(w => !w.issues.length).flatMap((w) => {
  const own = (triggers.value ?? []).filter(t => t.projectIds.includes(id) && t.workflowId === w.id)
  const active = own.filter(t => t.active)
  const shown = active.length ? active : own
  const paused = !w.enabled || !active.length
  // A security run takes the advisories an update closes, so it only starts on a live workflow with something to fix.
  const runsSecurity = (t: { source: string }) => t.source === 'security' && !paused && securityFixable.value
  const trigger = shown.find(startsDirectly) ?? shown.find(runsSecurity) ?? shown[0]
  const direct = !!trigger && (startsDirectly(trigger) || runsSecurity(trigger))
  return trigger ? [{ id: w.id, name: w.name, trigger, more: own.length - 1, direct, paused }] : []
}).sort((a, b) => Number(b.direct) - Number(a.direct) || Number(a.paused) - Number(b.paused) || a.name.localeCompare(b.name)))

const steps = computed(() => nextSteps(sessions.value, {
  tracker: Object.keys(project.value?.links ?? {}).length > 0,
  securityWorkflow: !!security.value?.automation,
}))
// Kept in the browser: whoever closed them does not need them on the next visit.
const dismissed = useCookie<number[]>('knecht-next-steps-dismissed', { default: () => [], maxAge: 60 * 60 * 24 * 365 })
const showSteps = computed(() => steps.value.some(step => !step.done) && !dismissed.value.includes(id))
const startSession = useStartSession(id)

function addSecurityWorkflow() {
  const shared = security.value?.sharedWorkflow
  return shared ? securityFix.joinWorkflow(shared.workflowId) : securityFix.createWorkflow()
}
// The trigger's branch is the base of its runs, as when the trigger fires on its own.
function startWorkflow(row: { id: number, trigger: { source: string, branch: string | null } }) {
  if (row.trigger.source === 'security') return securityFix.runWorkflow(row.id)
  const base = row.trigger.branch ?? project.value?.defaultBranch ?? 'main'
  return startRun(row.id, base, base)
}
</script>

<template>
  <KProjectSetup
    v-if="project?.setup"
    :project="project"
  />
  <div
    v-else-if="project"
    class="grid grid-cols-1 items-start gap-4.5 lg:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]"
  >
    <!-- Sidebar sizing matches workflows/[id].vue, keep them in sync. -->
    <div class="flex min-w-0 flex-col gap-4.5">
      <KSecurityTeaser
        :project-id="id"
        :security="security"
      />
      <KProjectNextSteps
        v-if="showSteps"
        :project-id="id"
        :steps="steps"
        :adding-workflow="securityFix.busy.value"
        @dismiss="dismissed = [...dismissed, id]"
        @start-session="startSession = true"
        @add-workflow="addSecurityWorkflow"
      />
      <KPanel
        v-if="!latest || !latestRun"
        title="Sessions"
        icon="i-lucide-messages-square"
        :pad="0"
      >
        <KEmptyState
          icon="i-lucide-messages-square"
        >
          No sessions yet. Start one and give Knecht its first task.
        </KEmptyState>
      </KPanel>
      <div
        v-else
        class="k-card overflow-hidden"
      >
        <div class="flex h-10 items-center gap-2.5 border-b border-muted px-4.5">
          <UIcon
            name="i-lucide-messages-square"
            class="size-4 text-primary"
          />
          <span class="text-sm font-medium text-default">Sessions</span>
          <NuxtLink
            :to="sessionsPath"
            aria-label="All sessions"
            class="ml-auto flex text-dimmed transition-[color,translate] hover:translate-x-0.5 hover:text-highlighted"
          >
            <UIcon
              name="i-lucide-arrow-right"
              class="size-4"
            />
          </NuxtLink>
        </div>
        <div class="grid grid-cols-1 gap-6 p-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div class="min-w-0">
            <NuxtLink
              :to="sessionTo(latest)"
              :aria-label="`Open session ${sessionTitle(latest)}`"
              class="relative block aspect-video overflow-hidden rounded-md border border-default bg-base transition-colors hover:border-accented"
            >
              <iframe
                v-if="previewUrl"
                :src="previewUrl"
                title="Preview"
                tabindex="-1"
                loading="lazy"
                class="pointer-events-none absolute left-0 top-0 h-[400%] w-[400%] origin-top-left scale-25 transition-opacity duration-300"
                :class="{ 'opacity-0': !previewLoaded }"
                @load="previewLoaded = true"
              />
              <div
                v-else
                class="absolute inset-0 flex items-center justify-center px-4 text-center"
              >
                <KEmptyState>
                  No live preview
                </KEmptyState>
              </div>
            </NuxtLink>
          </div>

          <div class="relative flex min-w-0 flex-col">
            <div class="flex min-w-0 items-center gap-3">
              <h2 class="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight text-highlighted">
                <NuxtLink :to="sessionTo(latest)">
                  {{ sessionTitle(latest) }}
                </NuxtLink>
              </h2>
              <KStatusBadge :meta="sessionStatusMeta(latest)" />
            </div>
            <p class="mt-2 max-w-[60ch] text-sm text-default">
              <KSpinner
                v-if="latestDiagnosis?.state === 'pending'"
                class="mr-1 inline-block size-3 align-[-1px] text-dimmed"
              />{{ sessionStatusLine(latest) }}
            </p>
            <div
              v-if="latestDiagnosis?.state === 'done' && latestDiagnosis.steps.length && latestRun.workflowId"
              class="mt-3 flex flex-wrap gap-1.5"
            >
              <UButton
                v-for="s in latestDiagnosis.steps"
                :key="s.id"
                :to="{ path: `/workflows/${latestRun.workflowId}`, query: { step: s.stepId } }"
                :label="`Open step ${s.label}`"
                color="neutral"
                variant="subtle"
              />
            </div>
            <dl class="mt-8 grid grid-cols-2 gap-x-6 gap-y-4 pr-7">
              <div
                v-for="f in latestFacts"
                :key="f.label"
                class="min-w-0"
              >
                <dt class="text-xs text-muted">
                  {{ f.label }}
                </dt>
                <dd class="mt-1 truncate text-sm text-highlighted">
                  <UTooltip
                    :text="f.tip"
                    :disabled="!f.tip"
                  >
                    <a
                      v-if="f.href"
                      :href="f.href"
                      target="_blank"
                      rel="noopener"
                      class="transition-colors hover:text-highlighted"
                    >{{ f.text }}</a>
                    <NuxtLink
                      v-else-if="f.to"
                      :to="f.to"
                      class="transition-colors hover:text-highlighted"
                    >
                      {{ f.text }}
                    </NuxtLink>
                    <span v-else>{{ f.text }}</span>
                  </UTooltip>
                </dd>
              </div>
            </dl>
            <NuxtLink
              :to="sessionTo(latest)"
              :aria-label="`Open session ${sessionTitle(latest)}`"
              class="absolute right-0 bottom-px flex text-dimmed transition-[color,translate] hover:translate-x-0.5 hover:text-highlighted"
            >
              <UIcon
                name="i-lucide-arrow-right"
                class="size-4.5"
              />
            </NuxtLink>
          </div>
        </div>

        <div
          v-if="otherSessions.length || doneSessions"
          class="border-t border-muted"
        >
          <NuxtLink
            v-for="o in otherSessions"
            :key="o.session.id"
            :to="sessionTo(o.session)"
            class="flex items-center gap-3 border-b border-muted px-5 py-3 transition-colors last:border-b-0 hover:bg-elevated"
          >
            <UIcon
              :name="o.icon"
              class="size-4 flex-none"
              :style="{ color: o.color }"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-highlighted">{{ sessionTitle(o.session) }}</span>
              <span class="block truncate text-sm text-muted">{{ o.detail }}</span>
            </span>
            <KStatusBadge :meta="sessionStatusMeta(o.session)" />
            <UTooltip
              :text="fullTime(o.lastRunAt)"
              :disabled="!o.lastRunAt"
            >
              <span class="w-14 flex-none text-right text-xs tabular-nums text-dimmed">{{ timeAgo(o.lastRunAt) }}</span>
            </UTooltip>
          </NuxtLink>
          <NuxtLink
            v-if="doneSessions"
            :to="{ path: sessionsPath, query: { done: '1' } }"
            class="block border-t border-muted px-5 py-2.5 text-xs text-muted transition-colors first:border-t-0 hover:text-highlighted"
          >
            {{ doneSessions }} done {{ doneSessions === 1 ? 'session' : 'sessions' }}
          </NuxtLink>
        </div>
      </div>
    </div>

    <div class="flex flex-col gap-4.5 lg:sticky lg:top-5">
      <KPanel
        title="Environment"
        icon="i-lucide-box"
      >
        <template #action>
          <NuxtLink
            :to="`/projects/${id}/settings`"
            aria-label="Environment settings"
            class="flex text-dimmed transition-[color,translate] hover:translate-x-0.5 hover:text-highlighted"
          >
            <UIcon
              name="i-lucide-arrow-right"
              class="size-4"
            />
          </NuxtLink>
        </template>
        <div class="flex items-end gap-3">
          <KRunSparkline
            :stats="stats"
            class="h-20 flex-1"
          />
          <KRunStatsText
            :stats="stats"
            class="flex-none"
          />
        </div>
        <dl class="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1 border-t border-muted pt-4 text-sm">
          <template
            v-for="f in environmentFacts"
            :key="f.label"
          >
            <dt class="text-dimmed">
              {{ f.label }}
            </dt>
            <dd class="truncate text-right text-default">
              {{ f.text }}
            </dd>
          </template>
        </dl>
      </KPanel>

      <KPanel
        title="Workflows"
        icon="i-lucide-zap"
        accent="var(--status-amber)"
        :pad="0"
      >
        <template #action>
          <NuxtLink
            :to="'/workflows'"
            aria-label="All workflows"
            class="flex text-dimmed transition-[color,translate] hover:translate-x-0.5 hover:text-highlighted"
          >
            <UIcon
              name="i-lucide-arrow-right"
              class="size-4"
            />
          </NuxtLink>
        </template>
        <KEmptyState
          v-if="!workflowRows.length"
          class="px-5 py-4.25"
        >
          No workflow is triggered by this project.
        </KEmptyState>
        <div
          v-else
          class="@container"
        >
          <div class="k-scrollbar-slim max-h-80 overflow-x-hidden overflow-y-auto">
            <!-- Sized from the panel, not the scroll area: a scrollbar that takes up width must not shift the rows. -->
            <div class="flex w-[100cqw] flex-col">
              <div
                v-for="row in workflowRows"
                :key="row.id"
                class="relative flex items-center gap-3 border-b border-muted px-5 py-3 transition-colors last:border-b-0 hover:bg-elevated"
                :style="{ opacity: row.paused ? 0.55 : 1 }"
              >
                <NuxtLink
                  :to="`/workflows/${row.id}`"
                  class="flex min-w-0 flex-1 items-center gap-3 text-left after:absolute after:inset-0"
                >
                  <KStepIcon
                    :icon="triggerMeta(row.trigger).icon"
                    :color="triggerMeta(row.trigger).color"
                    :size="34"
                    :radius="8"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-sm font-medium text-highlighted">
                      {{ row.name }}
                    </span>
                    <span class="block truncate text-sm text-muted">
                      {{ row.paused ? 'Paused' : row.trigger.event }} · {{ triggerMeta(row.trigger).label }}<template v-if="row.more > 0"> · +{{ row.more }}</template>
                    </span>
                  </span>
                </NuxtLink>
                <KIconButton
                  v-if="row.direct"
                  icon="i-lucide-play"
                  size="xs"
                  class="relative -mr-1"
                  :label="`Run ${row.name} now`"
                  :disabled="starting || securityFix.busy.value"
                  @click="startWorkflow(row)"
                />
                <KIconButton
                  v-else
                  :to="`/workflows/${row.id}`"
                  icon="i-lucide-arrow-right"
                  size="xs"
                  class="relative -mr-1"
                  :label="`Open ${row.name}`"
                />
              </div>
            </div>
          </div>
        </div>
      </KPanel>
    </div>
  </div>
</template>
