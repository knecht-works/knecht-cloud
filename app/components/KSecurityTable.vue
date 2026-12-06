<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ProjectAction, ProjectIssue, Severity } from '@knecht-works/bote'
import { UIcon } from '#components'
import { actionKey, type SecurityPlanView } from '#shared/utils/security'
import KSecurityIssueList from '~/components/KSecurityIssueList.vue'
import KSecurityMix from '~/components/KSecurityMix.vue'

const props = defineProps<{
  plan: SecurityPlanView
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

const issuesById = computed(() => new Map(props.plan.issues.map(i => [i.id, i])))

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

const updates = computed(() => rows(props.plan.actions.filter(a => a.kind === 'update' || a.kind === 'refresh')))
const updateHint = computed(() => props.plan.actions.some(a => a.kind === 'refresh' && a.manager === 'yarn')
  ? 'Remove these packages and the ones requiring them from yarn.lock, then run yarn install.'
  : null)

const open = ref(new Set<string>())
function toggle(key: string) {
  const next = new Set(open.value)
  if (!next.delete(key)) next.add(key)
  open.value = next
}

function detail(r: Row): string {
  const parts: string[] = []
  if (r.open.length) parts.push(`${r.open.length} stay open`)
  if (r.constraint) parts.push(`raise "${r.constraint}" in ${r.manifest}`)
  if (r.packages.length > 3) parts.push(`${r.packages.length} packages`)
  if (r.brings.length) parts.push(`also updates ${r.brings.join(', ')}`)
  return parts.join(' · ')
}

function why(a: ProjectAction): string {
  switch (a.kind) {
    case 'blocked': return a.blockedBy ? `Held back: ${a.blockedBy.package} ${a.blockedBy.version} needs ${a.blockedBy.on} ${a.blockedBy.constraint}` : 'Held back'
    case 'unresolved': return 'Needs a manual look'
    case 'unfixed': return 'No fixed release yet'
    default: return `Updating to ${a.target} does not fix it`
  }
}

const stayOpen = computed(() => {
  const closable = new Set(props.plan.closable)
  const groups = new Map<string, { causes: { package: string, installed: string, why: string }[], issues: ProjectIssue[] }>()
  for (const i of props.plan.issues) {
    if (closable.has(i.id)) continue
    const causes = props.plan.actions
      .filter(a => a.closes.includes(i.id) || a.open.includes(i.id))
      .map(a => ({ package: a.package, installed: a.installed, why: why(a) }))
    const key = JSON.stringify(causes)
    const group = groups.get(key) ?? { causes, issues: [] }
    group.issues.push(i)
    groups.set(key, group)
  }
  return [...groups].map(([key, g]) => ({ key: `stay:${key}`, ...g }))
})

const widest = computed(() => Math.max(1, ...updates.value.map(r => r.closes.length), ...stayOpen.value.map(g => g.issues.length)))
</script>

<template>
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
    <tbody v-if="updateHint">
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
    <tbody v-if="stayOpen.length">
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
</template>
