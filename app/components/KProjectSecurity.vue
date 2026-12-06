<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ProjectAction, ProjectIssue, Severity } from '@knecht-works/bote'
import { NuxtLink, UIcon, UTooltip } from '#components'
import { actionKey, type ProjectSecurity } from '#shared/utils/security'
import KSecurityFixButton from '~/components/KSecurityFixButton.vue'
import { SEVERITY_COLOR, severityMeta, timeAgo } from '~/utils/dashboard'
import KSecurityIssueList from '~/components/KSecurityIssueList.vue'
import KSecurityMix from '~/components/KSecurityMix.vue'

const props = defineProps<{
  projectId: number
  security: ProjectSecurity | null | undefined
  failed: boolean
}>()

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'unknown', 'moderate', 'low']

interface Row {
  key: string
  name: string
  manifest: string
  packages: string[]
  installed: string
  target: string | null
  severity: Severity
  closes: string[]
  open: string[]
  constraint?: string
  brings: string[]
}

const plan = computed(() => props.security?.plan ?? null)
const issuesById = computed(() => new Map((plan.value?.issues ?? []).map(i => [i.id, i])))

// Packages of one vendor that move from the same version to the same version are one update, like typo3/cms-*.
function rows(actions: ProjectAction[]): Row[] {
  const groups = new Map<string, ProjectAction[]>()
  for (const a of actions) {
    const key = `${a.package.split('/')[0]}|${a.installed}|${a.target}`
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  return [...groups.values()].map((list) => {
    const first = list[0]!
    const packages = list.map(a => a.package)
    return {
      key: actionKey(first),
      name: packages.length > 3 ? `${first.package.split('/')[0]}/*` : packages.join(', '),
      manifest: first.manager === 'composer' ? 'composer.json' : 'package.json',
      packages,
      installed: first.installed,
      target: first.target,
      severity: SEVERITY_ORDER.find(s => list.some(a => a.severity === s)) ?? 'unknown',
      closes: [...new Set(list.flatMap(a => a.closes))],
      open: [...new Set(list.flatMap(a => a.open))],
      constraint: list.find(a => a.constraint)?.constraint,
      brings: [...new Set(list.flatMap(a => a.brings?.map(b => b.package) ?? []))].filter(p => !packages.includes(p)),
    }
  }).sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.closes.length - a.closes.length)
}

const updates = computed(() => rows((plan.value?.actions ?? []).filter(a => a.kind === 'update' || a.kind === 'refresh')))
const updateHint = computed(() => plan.value?.actions.some(a => a.kind === 'refresh' && a.manager === 'yarn')
  ? 'Remove these packages and the ones requiring them from yarn.lock, then run yarn install.'
  : null)

const open = ref(new Set<string>())
function toggle(key: string) {
  const next = new Set(open.value)
  if (!next.delete(key)) next.add(key)
  open.value = next
}

const fixable = computed(() => !!props.security?.plan?.closable.length)

function detail(r: Row): string {
  const parts: string[] = []
  if (r.open.length) parts.push(`${r.open.length} stay open`)
  if (r.constraint) parts.push(`raise "${r.constraint}" in ${r.manifest}`)
  if (r.packages.length > 3) parts.push(`${r.packages.length} packages`)
  if (r.brings.length) parts.push(`also updates ${r.brings.join(', ')}`)
  return parts.join(' · ')
}

const bands = computed(() => (['critical', 'high', 'moderate', 'low', 'unknown'] as Severity[]).flatMap((severity) => {
  const count = (plan.value?.issues ?? []).filter(i => i.severity === severity).length
  return count ? [{ severity, count, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] }] : []
}))
const only = computed(() => bands.value.length === 1 ? bands.value[0]! : null)
const hovered = ref<Severity | null>(null)
const legend = computed(() => (['critical', 'high', 'moderate', 'low'] as Severity[]).map(severity => bands.value.find(b => b.severity === severity) ?? { severity, count: 0, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] })
  .concat(bands.value.filter(b => b.severity === 'unknown')))
const focused = computed(() => plan.value?.issues.length ? legend.value.find(b => b.severity === hovered.value) ?? null : null)
const summary = computed(() => !!plan.value?.lockfiles.length)
const arcs = computed(() => {
  const total = plan.value?.issues.length ?? 0
  const gap = bands.value.length > 1 ? 1.5 : 0
  let start = 0
  return bands.value.map((b) => {
    const share = b.count / total * 100
    const length = Math.max(share - gap, 0.5)
    const arc = { ...b, dash: `${length} ${100 - length}`, offset: -start }
    start += share
    return arc
  })
})

function why(a: ProjectAction): string {
  switch (a.kind) {
    case 'blocked': return a.blockedBy ? `Held back: ${a.blockedBy.package} ${a.blockedBy.version} needs ${a.blockedBy.on} ${a.blockedBy.constraint}` : 'Held back'
    case 'unresolved': return 'Needs a manual look'
    case 'unfixed': return 'No fixed release yet'
    default: return `Updating to ${a.target} does not fix it`
  }
}
const stayOpen = computed(() => {
  const closable = new Set(plan.value?.closable ?? [])
  const groups = new Map<string, { causes: { package: string, installed: string, why: string }[], issues: ProjectIssue[] }>()
  for (const i of plan.value?.issues ?? []) {
    if (closable.has(i.id)) continue
    const causes = (plan.value?.actions ?? [])
      .filter(a => a.closes.includes(i.id) || a.open.includes(i.id))
      .map(a => ({ package: a.package, installed: a.installed, why: why(a) }))
    const key = JSON.stringify(causes)
    const group = groups.get(key) ?? { causes, issues: [] }
    group.issues.push(i)
    groups.set(key, group)
  }
  return [...groups].map(([key, g]) => ({ key: `stay:${key}`, ...g }))
})
const stayOpenCount = computed(() => stayOpen.value.reduce((n, g) => n + g.issues.length, 0))
const widest = computed(() => Math.max(1, ...updates.value.map(r => r.closes.length), ...stayOpen.value.map(g => g.issues.length)))

const checkedAt = computed(() => props.security?.plannedAt && !props.security.planning ? new Date(props.security.plannedAt * 1000).toLocaleString() : '')
const status = computed(() => {
  if (props.security?.planning) return 'Checking…'
  if (props.security?.plannedAt) return `Checked ${timeAgo(props.security.plannedAt)}`
  return ''
})

const empty = computed(() => {
  if (props.failed || (props.security?.error && !plan.value)) return 'Could not check for security issues.'
  if (!plan.value) return 'Checking the lockfiles…'
  if (!plan.value.lockfiles.length) return 'No lockfile on the default branch.'
  if (plan.value.issues.length) return ''
  return 'No known security issues.'
})
const clean = computed(() => !props.failed && summary.value && !plan.value!.issues.length)
const npmMissing = computed(() => {
  const checks = props.security?.checks
  if (!checks?.npm || !plan.value?.lockfiles.length || plan.value.lockfiles.some(l => l.ecosystem === 'npm')) return ''
  return `No package-lock.json, pnpm-lock.yaml or yarn.lock in ${checks.npmDir ? `${checks.npmDir}/` : 'the repository root'}.`
})
</script>

<template>
  <div class="grid grid-cols-1 items-start gap-4.5 xl:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]">
    <div
      class="k-card min-w-0 overflow-hidden"
      :class="{ 'self-stretch': clean }"
    >
      <div
        v-if="clean"
        class="flex h-full flex-col items-center justify-center gap-4 px-5 py-10"
      >
        <video
          autoplay
          loop
          muted
          playsinline
          aria-hidden="true"
          poster="/mascot/mascotDance.png"
          class="h-96 w-auto drop-shadow-mascot motion-reduce:hidden"
        >
          <source
            src="/mascot/mascotDance.mov"
            type="video/mp4; codecs=hvc1"
          >
          <source
            src="/mascot/mascotDance.webm"
            type="video/webm"
          >
        </video>
        <img
          src="/mascot/mascotDance.png"
          alt=""
          class="hidden h-96 w-auto drop-shadow-mascot motion-reduce:block"
        >
        <p class="text-2sm text-muted">
          {{ empty }}
        </p>
      </div>
      <div
        v-else-if="empty"
        class="flex items-center gap-3 px-5 py-4"
      >
        <p class="min-w-0 flex-1 text-2sm text-muted">
          {{ empty }}
        </p>
        <UTooltip
          v-if="!summary"
          :text="checkedAt"
          :disabled="!checkedAt"
        >
          <span class="flex flex-none items-center gap-1.5 text-xs text-dimmed">
            <UIcon
              v-if="security?.planning"
              name="i-lucide-loader-circle"
              class="size-3 animate-spin motion-reduce:animate-none"
            />
            {{ status }}
          </span>
        </UTooltip>
      </div>

      <template v-else-if="plan">
        <table
          v-if="updates.length || stayOpen.length"
          class="w-full border-separate border-spacing-0 text-sm [&_tbody>tr:first-child>*]:border-t [&_tbody>tr:first-child>*]:border-muted [&_tbody:has(>tr>th)+tbody>tr:first-child>*]:border-t-0 [&_thead+tbody>tr:first-child>*]:border-t-0"
        >
          <thead v-if="updates.length">
            <tr class="text-xs text-highlighted [&>th]:border-b [&>th]:border-default [&>th]:bg-elevated/50 [&>th]:bg-clip-padding">
              <th class="py-2.5 pl-5 pr-3 text-left font-medium">
                Updates
              </th>
              <th class="hidden w-40 px-3 py-2.5 text-left font-medium md:table-cell 2xl:w-48">
                Update
              </th>
              <th class="hidden w-1/5 px-3 py-2.5 text-left font-medium lg:table-cell">
                Closes
              </th>
              <th class="w-px px-3 py-2.5 text-right font-medium">
                Issues
              </th>
              <th class="w-10 pr-5" />
            </tr>
          </thead>
          <tbody
            v-if="updateHint"
          >
            <tr>
              <td
                colspan="5"
                class="px-5 py-2.5 text-xs text-dimmed"
              >
                {{ updateHint }}
              </td>
            </tr>
          </tbody>
          <tbody
            v-for="r in updates"
            :key="r.key"
          >
            <tr
              class="group cursor-pointer"
              @click="toggle(r.key)"
            >
              <td class="max-w-0 py-2.5 pl-5 pr-3">
                <span class="block truncate font-medium text-highlighted">{{ r.name }}</span>
                <span
                  v-if="detail(r)"
                  class="block truncate text-xs text-dimmed"
                >{{ detail(r) }}</span>
                <span class="block text-xs text-dimmed md:hidden">{{ r.installed }}<template v-if="r.target"> → {{ r.target }}</template></span>
              </td>
              <td class="hidden whitespace-nowrap px-3 py-2.5 text-xs text-dimmed md:table-cell">
                {{ r.installed }}<template v-if="r.target">
                  → <span class="text-toned">{{ r.target }}</span>
                </template>
              </td>
              <td class="hidden px-3 py-2.5 lg:table-cell">
                <KSecurityMix
                  :issues="r.closes.flatMap(id => issuesById.get(id) ?? [])"
                  :max="widest"
                />
              </td>
              <td class="px-3 py-2.5 text-right text-toned">
                {{ r.closes.length }}
              </td>
              <td class="pr-5 text-right">
                <button
                  type="button"
                  :aria-expanded="open.has(r.key)"
                  :aria-label="`Show issues of ${r.name}`"
                  class="align-middle text-dimmed group-hover:text-highlighted"
                  @click.stop="toggle(r.key)"
                >
                  <UIcon
                    name="i-lucide-chevron-down"
                    class="size-3.5 transition-transform"
                    :class="open.has(r.key) ? 'rotate-180' : ''"
                  />
                </button>
              </td>
            </tr>
            <tr v-if="open.has(r.key)">
              <td
                colspan="5"
                class="px-5 pb-3"
              >
                <p
                  v-if="r.packages.length > 3"
                  class="mb-1.5 text-xs text-dimmed"
                >
                  {{ r.packages.join(', ') }}
                </p>
                <KSecurityIssueList
                  class="w-0 min-w-full"
                  :issues="[...r.closes, ...r.open].flatMap(id => issuesById.get(id) ?? [])"
                  :faded="r.open"
                />
              </td>
            </tr>
          </tbody>
          <tbody
            v-if="stayOpen.length"
          >
            <tr class="text-xs text-highlighted [&>th]:border-y [&>th]:border-default [&>th]:bg-elevated/50 [&>th]:bg-clip-padding">
              <th class="py-2.5 pl-5 pr-3 text-left font-medium">
                Not updatable
              </th>
              <th class="hidden md:table-cell" />
              <th class="hidden w-1/5 lg:table-cell" />
              <th class="w-px" />
              <th class="w-10 pr-5" />
            </tr>
          </tbody>
          <tbody
            v-for="g in stayOpen"
            :key="g.key"
          >
            <tr
              class="group cursor-pointer"
              @click="toggle(g.key)"
            >
              <td class="max-w-0 py-2.5 pl-5 pr-3">
                <span class="flex min-w-0 items-baseline gap-2">
                  <span class="truncate font-medium text-highlighted">{{ g.causes.map(c => c.package).join(', ') || 'Unknown package' }}</span>
                  <span class="flex-none text-xs text-dimmed">{{ g.causes.map(c => c.installed).join(', ') }}</span>
                </span>
                <span class="block truncate text-xs text-dimmed">{{ [...new Set(g.causes.map(c => c.why))].join(' · ') }}</span>
              </td>
              <td class="hidden md:table-cell" />
              <td class="hidden px-3 py-2.5 lg:table-cell">
                <KSecurityMix
                  :issues="g.issues"
                  :max="widest"
                />
              </td>
              <td class="px-3 py-2.5 text-right text-toned">
                {{ g.issues.length }}
              </td>
              <td class="pr-5 text-right">
                <button
                  type="button"
                  :aria-expanded="open.has(g.key)"
                  aria-label="Show issues"
                  class="align-middle text-dimmed group-hover:text-highlighted"
                  @click.stop="toggle(g.key)"
                >
                  <UIcon
                    name="i-lucide-chevron-down"
                    class="size-3.5 transition-transform"
                    :class="open.has(g.key) ? 'rotate-180' : ''"
                  />
                </button>
              </td>
            </tr>
            <tr v-if="open.has(g.key)">
              <td
                colspan="5"
                class="px-5 pb-3"
              >
                <KSecurityIssueList
                  class="w-0 min-w-full"
                  :issues="g.issues"
                />
              </td>
            </tr>
          </tbody>
        </table>

        <p
          v-for="p in plan.problems"
          :key="p.file"
          class="border-t border-muted px-5 py-2.5 text-xs text-dimmed"
        >
          {{ p.file }} could not be read: {{ p.message }}
        </p>
      </template>
      <p
        v-if="npmMissing"
        class="border-t border-muted px-5 py-2.5 text-xs text-dimmed"
      >
        {{ npmMissing }}
      </p>
    </div>

    <aside class="grid gap-4.5 lg:grid-cols-2 xl:grid-cols-1">
      <div
        v-if="plan && summary"
        class="k-card p-4.5"
      >
        <div class="mb-2 flex min-h-8 items-center justify-between gap-3">
          <UTooltip
            :text="checkedAt"
            :disabled="!checkedAt"
          >
            <span class="flex items-center gap-1.5 text-xs text-dimmed">
              <UIcon
                v-if="security?.planning"
                name="i-lucide-loader-circle"
                class="size-3 animate-spin motion-reduce:animate-none"
              />
              {{ status }}
            </span>
          </UTooltip>
          <KSecurityFixButton
            v-if="fixable"
            :project-id="projectId"
            :security="security!"
            neutral
          />
        </div>
        <div class="flex items-center gap-8">
          <div class="relative my-4 size-28 flex-none">
            <svg
              viewBox="0 0 36 36"
              class="size-full -rotate-90"
              aria-hidden="true"
            >
              <circle
                v-if="!arcs.length"
                cx="18"
                cy="18"
                r="15.9155"
                fill="none"
                stroke-width="3.5"
                stroke="var(--primary)"
              />
              <circle
                v-for="a in arcs"
                :key="a.severity"
                cx="18"
                cy="18"
                r="15.9155"
                fill="none"
                :stroke-width="hovered === a.severity ? 4.5 : 3.5"
                :stroke="a.color"
                :stroke-dasharray="a.dash"
                :stroke-dashoffset="a.offset"
                :opacity="hovered && hovered !== a.severity ? 0.35 : 1"
                class="cursor-pointer transition-[opacity,stroke-width]"
                @mouseenter="hovered = a.severity"
                @mouseleave="hovered = null"
              />
            </svg>
            <span class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span
                class="text-2xl font-semibold leading-none text-highlighted"
                :style="{ color: (focused ?? only)?.color ?? (plan.issues.length ? undefined : 'var(--primary)') }"
              >{{ focused ? focused.count : plan.issues.length }}</span>
              <span class="mt-1 text-xs text-muted">{{ focused ? focused.label : plan.issues.length === 1 ? 'Issue' : 'Issues' }}</span>
            </span>
          </div>
          <ul class="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <li
              v-for="b in legend"
              :key="b.severity"
              class="flex items-center gap-2 transition-opacity"
              :class="[focused && focused.severity !== b.severity ? 'opacity-40' : '', plan.issues.length ? 'cursor-pointer' : '']"
              @mouseenter="hovered = b.severity"
              @mouseleave="hovered = null"
            >
              <span
                class="size-1.5 rounded-full"
                :style="{ background: b.color }"
              />
              <span class="flex-1 text-toned">{{ b.label }}</span>
              <span class="text-highlighted">{{ b.count }}</span>
            </li>
          </ul>
        </div>
        <div
          v-if="stayOpenCount"
          class="mt-4 grid grid-cols-2 gap-2"
        >
          <div class="rounded-md border border-muted px-3 py-2">
            <span class="block text-lg font-semibold text-primary">{{ plan.issues.length - stayOpenCount }}</span>
            <span class="text-xs text-dimmed">Fixable by update</span>
          </div>
          <div class="rounded-md border border-muted px-3 py-2">
            <span class="block text-lg font-semibold text-highlighted">{{ stayOpenCount }}</span>
            <span class="text-xs text-dimmed">Not updatable</span>
          </div>
        </div>
        <div
          v-if="security?.automation"
          class="mt-4 flex text-xs"
        >
          <p
            class="flex min-w-0 items-center gap-1.5 text-dimmed"
            title="Runs when new advisories come in"
          >
            <UIcon
              name="i-lucide-zap"
              class="size-3.5 flex-none"
            />
            <span class="truncate">Connected with "<NuxtLink
              :to="`/workflows/${security.automation.workflowId}`"
              class="text-toned transition-colors hover:text-highlighted"
            >{{ security.automation.workflowName }}</NuxtLink>" workflow</span>
          </p>
        </div>
      </div>
      <slot />
    </aside>
  </div>
</template>
