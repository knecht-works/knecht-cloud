<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { createError, definePageMeta } from '#imports'
import {
  UAlert,
  UButton,
  UChatMessage,
  UChatPrompt,
  UChatPromptSubmit,
  UCheckbox,
  UDropdownMenu,
  UFormField,
  UIcon,
  UInput,
  UInputNumber,
  UModal,
  USelect,
  USelectMenu,
  USwitch,
  UTextarea,
} from '#components'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KBgField from '~/components/KBgField.vue'
import KLastUsedBadge from '~/components/KLastUsedBadge.vue'
import KPanel from '~/components/KPanel.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KStatusDot from '~/components/KStatusDot.vue'
import KToggle from '~/components/KToggle.vue'
import KTopBar from '~/components/KTopBar.vue'
import ChatComark from '~/components/chat/Comark'
import {
  IDLE_STATUS_META,
  RUN_STATUS_META,
  SEVERITY_COLOR,
  runStatusMeta,
  severityMeta,
} from '~/utils/dashboard'
import type { RunStatusMeta } from '~/utils/dashboard'
import type { Severity } from '@knecht-works/bote'

definePageMeta({ layout: false })

if (!import.meta.dev) {
  throw createError({ statusCode: 404, statusMessage: 'Page not found' })
}

const SURFACE_DEFAULTS = [
  { key: '--ui-bg-base', label: 'bg-base', role: 'Canvas, sidebar, terminal', value: '#000000' },
  { key: '--ui-bg', label: 'bg-default', role: 'Cards, panels, modals, dropdowns', value: '#0a0a0a' },
  { key: '--ui-bg-elevated', label: 'bg-elevated', role: 'Inputs, chat prompt, badges, code blocks', value: '#111113' },
  { key: '--ui-bg-hover', label: 'bg-hover', role: 'Hover and active on base and default', value: '#1a1a1d' },
  { key: '--ui-bg-accented', label: 'bg-accented', role: 'Icon boxes, chips, hover and active on elevated', value: '#232327' },
] as const

const surfaceValues = ref<Record<string, string>>(
  Object.fromEntries(SURFACE_DEFAULTS.map(s => [s.key, s.value])),
)
const copied = ref(false)

function updateSurface(key: string, value: string) {
  surfaceValues.value[key] = value
  if (import.meta.client) {
    document.documentElement.style.setProperty(key, value)
  }
}

function resetSurfaces() {
  for (const s of SURFACE_DEFAULTS) {
    surfaceValues.value[s.key] = s.value
    if (import.meta.client) {
      document.documentElement.style.removeProperty(s.key)
    }
  }
}

async function copySurfaceCss() {
  const css = SURFACE_DEFAULTS.map(s => `  ${s.key}: ${surfaceValues.value[s.key]};`).join('\n')
  await navigator.clipboard.writeText(css)
  copied.value = true
  setTimeout(() => {
    copied.value = false
  }, 1500)
}

onBeforeUnmount(resetSurfaces)

const SURFACE_SAMPLES = [
  { name: 'bg-base', cls: 'bg-base', desc: 'Step 0: page canvas, sidebar, terminal' },
  { name: 'bg-default', cls: 'bg-default', desc: 'Step 1: cards, panels, modals, dropdowns' },
  { name: 'bg-elevated', cls: 'bg-elevated', desc: 'Step 2: inputs, badges, user bubbles' },
  { name: 'bg-accented', cls: 'bg-accented', desc: 'Step 3: icon boxes, chips, hover on elevated' },
] as const

const HOVER_RULES = [
  { surface: 'bg-base', hover: 'hover:bg-hover', pinned: 'bg-hover', use: 'Sidebar, session nav, page header' },
  { surface: 'bg-default', hover: 'hover:bg-hover', pinned: 'bg-hover', use: 'Menu items, chips, small rows in cards' },
  { surface: 'bg-elevated', hover: 'hover:bg-accented', pinned: 'bg-accented', use: 'Tiles, select menu items, rows in nested boxes' },
] as const

const HOVER_ROW = 'relative flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors'

const TEXT_LEVELS = [
  { name: 'text-highlighted', cls: 'text-highlighted', sample: 'Headings and active labels' },
  { name: 'text-default', cls: 'text-default', sample: 'Body copy and list titles' },
  { name: 'text-muted', cls: 'text-muted', sample: 'Descriptions, metadata, neutral badges' },
  { name: 'text-dimmed', cls: 'text-dimmed', sample: 'Placeholders, separators, disabled' },
] as const

const STATUS_BADGES: RunStatusMeta[] = [
  RUN_STATUS_META.success,
  RUN_STATUS_META.running,
  RUN_STATUS_META.failed,
  RUN_STATUS_META.queued,
  RUN_STATUS_META.cancelled,
  runStatusMeta({ status: 'success', envState: 'stopped' }),
  runStatusMeta({ status: 'success', envState: 'archived' }),
  IDLE_STATUS_META,
]

const SEVERITIES: Severity[] = ['critical', 'high', 'moderate', 'low', 'unknown']

const CHART_TOKENS = [
  { name: '--chart-green', var: 'var(--chart-green)' },
  { name: '--chart-red', var: 'var(--chart-red)' },
  { name: '--chart-orange', var: 'var(--chart-orange)' },
  { name: '--chart-amber', var: 'var(--chart-amber)' },
  { name: '--chart-blue', var: 'var(--chart-blue)' },
  { name: '--chart-purple', var: 'var(--chart-purple)' },
  { name: '--chart-neutral', var: 'var(--chart-neutral)' },
] as const

const BRAND_TOKENS = [
  { name: 'Jira', token: '--brand-jira', icon: 'i-simple-icons-jira' },
  { name: 'Plane', token: '--brand-plane', icon: 'i-simple-icons-plane' },
  { name: 'Linear', token: '--brand-linear', icon: 'i-simple-icons-linear' },
  { name: 'Sentry', token: '--brand-sentry', icon: 'i-simple-icons-sentry' },
  { name: 'Craft', token: '--brand-craft', icon: 'i-lucide-box' },
  { name: 'Laravel', token: '--brand-laravel', icon: 'i-lucide-box' },
  { name: 'Statamic', token: '--brand-statamic', icon: 'i-lucide-box' },
  { name: 'TYPO3', token: '--brand-typo3', icon: 'i-lucide-box' },
  { name: 'Nuxt', token: '--brand-nuxt', icon: 'i-lucide-box' },
  { name: 'Next.js', token: '--brand-nextjs', icon: 'i-lucide-box' },
] as const

const BUTTON_SIZES = ['sm', 'md', 'lg'] as const

const inputVal = ref('knecht-works/demo-site')
const textareaVal = ref('Run composer update and open a pull request with a summary of changed packages.')
const numberVal = ref(30)
const selectVal = ref('craftcms')
const selectItems = [
  { label: 'Craft CMS', value: 'craftcms' },
  { label: 'Laravel', value: 'laravel' },
  { label: 'Nuxt', value: 'nuxt' },
  { label: 'WordPress', value: 'wordpress' },
]
const checkboxVal = ref(true)
const switchVal = ref(true)
const toggleVal = ref(true)
const chatPromptVal = ref('')
const chatMarkdownSample = `Ran \`ddev composer update craftcms/cms\` and verified the site boots cleanly.

\`\`\`php
<?php
function greet(string $name): string
{
    return "Hello, {$name}!";
}
\`\`\`

| Package | From | To |
| --- | --- | --- |
| craftcms/cms | 5.7.1 | 5.7.4 |
| yii2 | 2.0.51 | 2.0.52 |`

const modalOpen = ref(false)
const dropdownItems = computed(() => [
  { label: 'Open project', icon: 'i-lucide-folder-open' },
  { label: 'Run workflow', icon: 'i-lucide-play' },
  { label: 'Settings', icon: 'i-lucide-settings' },
])
</script>

<template>
  <div class="relative min-h-screen bg-base px-8 py-7 text-default">
    <KBgField />
    <div class="relative z-10 mx-auto flex max-w-6xl flex-col gap-6 pb-16">
      <KTopBar
        title="Kitchen Sink"
        sub="All surfaces, text steps, status triplets, charts, brands, buttons and form controls in one view."
      >
        <template #actions>
          <UDropdownMenu :items="dropdownItems">
            <UButton
              label="Dropdown"
              color="neutral"
              variant="subtle"
              trailing-icon="i-lucide-chevron-down"
            />
          </UDropdownMenu>
          <UButton
            label="Open modal"
            color="primary"
            @click="modalOpen = true"
          />
        </template>
      </KTopBar>

      <KPanel
        title="Live surface tuner"
        icon="i-lucide-sliders-horizontal"
      >
        <template #action>
          <div class="flex items-center gap-2">
            <UButton
              size="sm"
              color="neutral"
              variant="subtle"
              label="Reset"
              @click="resetSurfaces"
            />
            <UButton
              size="sm"
              color="neutral"
              variant="subtle"
              :label="copied ? 'Copied' : 'Copy CSS'"
              @click="copySurfaceCss"
            />
          </div>
        </template>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div
            v-for="s in SURFACE_DEFAULTS"
            :key="s.key"
            class="flex flex-col gap-2 rounded-md border border-default p-3"
            :class="s.label"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium text-highlighted">{{ s.label }}</span>
              <input
                type="color"
                :value="surfaceValues[s.key]"
                :aria-label="`Pick ${s.label}`"
                class="h-6 w-8 cursor-pointer rounded border border-default bg-transparent"
                @input="updateSurface(s.key, ($event.target as HTMLInputElement).value)"
              >
            </div>
            <UFormField :aria-label="`${s.label} hex`">
              <UInput
                :model-value="surfaceValues[s.key]"
                :aria-label="`${s.label} hex value`"
                @update:model-value="v => updateSurface(s.key, String(v))"
              />
            </UFormField>
            <span class="text-xs text-muted">{{ s.role }}</span>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Surfaces, nesting & borders"
        icon="i-lucide-layers"
      >
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div class="rounded-lg border border-default bg-base p-4">
            <div class="mb-2 text-xs font-medium text-muted">
              bg-base
            </div>
            <div class="rounded-lg border border-default bg-default p-4">
              <div class="mb-2 text-xs font-medium text-muted">
                bg-default (card / panel)
              </div>
              <div class="rounded-lg border border-default bg-elevated p-4">
                <div class="mb-2 text-xs font-medium text-muted">
                  bg-elevated (input / badge)
                </div>
                <div class="rounded-lg border border-accented bg-accented p-3">
                  <div class="text-xs font-medium text-highlighted">
                    bg-accented (chip / icon box / hover on elevated)
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="flex flex-col gap-3">
            <div class="grid grid-cols-1 gap-2">
              <div class="rounded-md border border-muted bg-default px-3.5 py-2.5 text-xs text-muted">
                <span class="font-medium text-default">border-muted</span> · inner dividers
              </div>
              <div class="rounded-md border border-default bg-default px-3.5 py-2.5 text-xs text-muted">
                <span class="font-medium text-default">border-default</span> · cards, panels, modals
              </div>
              <div class="rounded-md border border-accented bg-default px-3.5 py-2.5 text-xs text-muted">
                <span class="font-medium text-default">border-accented</span> · inputs and interactive hover borders
              </div>
            </div>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Hover & active states"
        icon="i-lucide-pointer"
      >
        <div class="flex flex-col gap-5">
          <div class="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div
              v-for="r in HOVER_RULES"
              :key="r.surface"
              class="flex flex-col gap-1 rounded-lg border border-default p-3"
              :class="r.surface"
            >
              <div class="mb-1 px-1">
                <div class="text-xs font-medium text-highlighted">
                  On {{ r.surface }}
                </div>
                <div class="text-xs text-muted">
                  {{ r.use }}
                </div>
              </div>
              <div :class="[HOVER_ROW, r.hover, 'text-muted hover:text-default']">
                <UIcon
                  name="i-lucide-play"
                  class="size-4 flex-none"
                />
                Rest (hover me)
                <span class="k-mono ml-auto text-xs text-dimmed">{{ r.hover }}</span>
              </div>
              <div :class="[HOVER_ROW, r.pinned, 'text-default']">
                <UIcon
                  name="i-lucide-play"
                  class="size-4 flex-none"
                />
                Hover
                <span class="k-mono ml-auto text-xs text-dimmed">{{ r.pinned }}</span>
              </div>
              <div :class="[HOVER_ROW, r.pinned, 'text-highlighted']">
                <span class="absolute inset-y-2 left-0 w-0.5 rounded-sm bg-primary" />
                <UIcon
                  name="i-lucide-play"
                  class="size-4 flex-none text-primary"
                />
                Active
                <span class="k-mono ml-auto text-xs text-dimmed">{{ r.pinned }}</span>
              </div>
            </div>
          </div>

          <ul class="flex list-disc flex-col gap-1 pl-5 text-xs text-muted">
            <li>Anything with its own box (nav item, menu item, row, tile) hovers with a fill: <span class="k-code">bg-hover</span> on base and default, <span class="k-code">bg-accented</span> on elevated.</li>
            <li>Full-width rows (table, list and drawer rows) are large surfaces, so they hover with <span class="k-code">bg-elevated</span>.</li>
            <li>Active uses the hover fill and stays there. Text goes <span class="k-code">text-muted</span>, <span class="k-code">text-default</span> on hover, <span class="k-code">text-highlighted</span> when active.</li>
            <li>The icon inherits the text color at rest and on hover. Only the active nav icon is primary.</li>
          </ul>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-2 rounded-lg border border-default bg-base p-3">
              <div class="px-1 text-xs text-muted">
                Full-width row
              </div>
              <div class="overflow-hidden rounded-lg border border-default bg-default text-sm text-default">
                <div class="cursor-pointer border-b border-muted px-3.5 py-2.5 transition-colors hover:bg-elevated">
                  Rest (hover me)
                </div>
                <div class="bg-elevated px-3.5 py-2.5">
                  Hover
                </div>
              </div>
            </div>

            <div class="flex flex-col gap-2 rounded-lg border border-default bg-base p-3">
              <div class="px-1 text-xs text-muted">
                Status surface: brighten, never fade
              </div>
              <div class="flex cursor-pointer items-center gap-2.5 rounded-lg bg-(--primary-bg) px-3 py-2 text-sm font-medium text-primary transition hover:brightness-125">
                <UIcon
                  name="i-lucide-arrow-up-circle"
                  class="size-4 flex-none"
                />
                Rest (hover me)
              </div>
              <div class="flex items-center gap-2.5 rounded-lg bg-(--primary-bg) px-3 py-2 text-sm font-medium text-primary brightness-125">
                <UIcon
                  name="i-lucide-arrow-up-circle"
                  class="size-4 flex-none"
                />
                Hover
              </div>
            </div>

            <div class="flex flex-col gap-2 rounded-lg border border-default bg-base p-3">
              <div class="px-1 text-xs text-muted">
                Card: the border hovers, the icon box stays
              </div>
              <div class="k-dashed group flex cursor-pointer items-center gap-3 rounded-lg bg-default px-3.5 py-3">
                <span class="grid size-8 flex-none place-items-center rounded-md border border-accented bg-elevated text-primary">
                  <UIcon
                    name="i-lucide-plus"
                    class="size-4"
                  />
                </span>
                <span class="text-sm font-medium text-default transition-colors group-hover:text-highlighted">Connect a new project</span>
              </div>
            </div>

            <div class="flex flex-col gap-2 rounded-lg border border-default bg-base p-3">
              <div class="px-1 text-xs text-muted">
                Inline link or bare icon: one text step, no fill
              </div>
              <div class="flex items-center gap-4 px-1 py-2 text-sm">
                <span class="cursor-pointer text-dimmed transition-colors hover:text-muted">dimmed</span>
                <span class="cursor-pointer text-muted transition-colors hover:text-default">muted</span>
                <span class="cursor-pointer text-default transition-colors hover:text-highlighted">default</span>
              </div>
            </div>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Text hierarchy across all 4 surfaces"
        icon="i-lucide-type"
      >
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div
            v-for="s in SURFACE_SAMPLES"
            :key="s.name"
            class="flex flex-col gap-2.5 rounded-lg border border-default p-4"
            :class="s.cls"
          >
            <span class="k-label">{{ s.name }}</span>
            <div
              v-for="t in TEXT_LEVELS"
              :key="t.name"
              class="flex flex-col"
            >
              <span
                class="text-sm font-medium"
                :class="t.cls"
              >{{ t.name }}</span>
              <span
                class="text-xs"
                :class="t.cls"
              >{{ t.sample }}</span>
            </div>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Badges & alerts"
        icon="i-lucide-shield-alert"
      >
        <div class="flex flex-col gap-5">
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div class="flex flex-col gap-2.5 rounded-lg border border-default bg-base p-4">
              <span class="k-label">Badges on bg-base</span>
              <div class="flex flex-wrap gap-2">
                <KStatusBadge
                  v-for="b in STATUS_BADGES"
                  :key="b.label"
                  :meta="b"
                />
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <KStatusBadge
                  v-for="sev in SEVERITIES"
                  :key="sev"
                  :meta="severityMeta(sev)"
                />
                <KLastUsedBadge />
              </div>
            </div>

            <div class="flex flex-col gap-2.5 rounded-lg border border-default bg-default p-4">
              <span class="k-label">Badges on bg-default</span>
              <div class="flex flex-wrap gap-2">
                <KStatusBadge
                  v-for="b in STATUS_BADGES"
                  :key="b.label"
                  :meta="b"
                />
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <KStatusBadge
                  v-for="sev in SEVERITIES"
                  :key="sev"
                  :meta="severityMeta(sev)"
                />
                <KLastUsedBadge />
                <span class="flex items-center gap-2 pl-2">
                  <KStatusDot color="primary" />
                  <KStatusDot color="orange" />
                  <KStatusDot color="amber" />
                  <KStatusDot color="error" />
                  <KStatusDot color="neutral" />
                </span>
              </div>
            </div>
          </div>

          <KAlertBanner icon="i-lucide-circle-alert">
            This filled note details some error information.
            <template #actions>
              <UButton
                label="Open step"
                color="neutral"
                size="sm"
              />
            </template>
          </KAlertBanner>

          <KAlertBanner
            icon="i-lucide-triangle-alert"
            tone="warning"
          >
            This filled note details some warning information.
            <template #actions>
              <UButton
                label="Upgrade"
                color="neutral"
                size="sm"
              />
            </template>
          </KAlertBanner>

          <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <UAlert
              color="error"
              variant="subtle"
              icon="i-lucide-circle-alert"
              description="UAlert error subtle without stacked headline."
            />
            <UAlert
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              description="UAlert warning subtle without stacked headline."
            />
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Charts & brand logos"
        icon="i-lucide-bar-chart-3"
      >
        <div class="flex flex-col gap-5">
          <div class="flex flex-col gap-2">
            <span class="k-label">Chart tokens (--chart-*)</span>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              <div
                v-for="c in CHART_TOKENS"
                :key="c.name"
                class="flex flex-col gap-1.5 rounded-md border border-muted bg-base p-2.5"
              >
                <span
                  class="h-6 w-full rounded-sm"
                  :style="{ background: c.var }"
                />
                <span class="truncate text-xs text-muted">{{ c.name.replace('--chart-', '') }}</span>
              </div>
            </div>
            <div class="mt-2 flex h-2 gap-1 overflow-hidden rounded-full">
              <span
                v-for="sev in SEVERITIES"
                :key="sev"
                class="flex-1"
                :style="{ background: SEVERITY_COLOR[sev] }"
                :title="sev"
              />
            </div>
          </div>

          <div class="flex flex-col gap-2">
            <span class="k-label">Brand tokens (--brand-*)</span>
            <div class="flex flex-wrap gap-2">
              <span
                v-for="b in BRAND_TOKENS"
                :key="b.name"
                class="flex h-8 items-center gap-2 rounded-md border border-default bg-base px-2.5 text-sm text-default"
              >
                <UIcon
                  :name="b.icon"
                  class="size-4"
                  :style="{ color: `var(${b.token})` }"
                />
                {{ b.name }}
              </span>
            </div>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Buttons (3 allowed styles)"
        icon="i-lucide-mouse-pointer-click"
      >
        <div class="flex flex-col gap-6">
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div class="flex flex-col gap-3 rounded-lg border border-default bg-base p-4">
              <span class="k-label">1. Solid (main actions: text or icon)</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="primary"
                  label="Primary"
                />
                <UButton
                  color="neutral"
                  label="Neutral"
                />
                <UButton
                  color="error"
                  label="Error"
                />
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="primary"
                  icon="i-lucide-plus"
                  aria-label="Add"
                />
                <UButton
                  color="neutral"
                  icon="i-lucide-arrow-right"
                  aria-label="Open"
                />
                <UButton
                  color="error"
                  icon="i-lucide-trash-2"
                  aria-label="Delete"
                />
              </div>
              <span class="k-label pt-1">Disabled</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="primary"
                  label="Primary"
                  disabled
                />
                <UButton
                  color="neutral"
                  label="Neutral"
                  disabled
                />
                <UButton
                  color="error"
                  label="Error"
                  disabled
                />
              </div>
            </div>

            <div class="flex flex-col gap-3 rounded-lg border border-default bg-base p-4">
              <span class="k-label">2. Subtle neutral (secondary: text or icon)</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="neutral"
                  variant="subtle"
                  label="Secondary"
                />
                <UButton
                  color="neutral"
                  variant="subtle"
                  icon="i-lucide-sliders-horizontal"
                  aria-label="Filter"
                />
                <UButton
                  color="neutral"
                  variant="subtle"
                  icon="i-lucide-ellipsis"
                  aria-label="More"
                />
              </div>
              <span class="k-label pt-1">Disabled</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="neutral"
                  variant="subtle"
                  label="Secondary"
                  disabled
                />
                <UButton
                  color="neutral"
                  variant="subtle"
                  icon="i-lucide-sliders-horizontal"
                  aria-label="Filter"
                  disabled
                />
              </div>
            </div>

            <div class="flex flex-col gap-3 rounded-lg border border-default bg-base p-4">
              <span class="k-label">3. Ghost neutral (small icons only)</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-arrow-right"
                  aria-label="Open"
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-plus"
                  aria-label="Add"
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-copy"
                  aria-label="Copy"
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-trash-2"
                  aria-label="Remove"
                />
              </div>
              <span class="k-label pt-1">Disabled</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-rotate-cw"
                  aria-label="Reload"
                  disabled
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-plus"
                  aria-label="Add"
                  disabled
                />
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div
              v-for="s in SURFACE_SAMPLES.slice(0, 3)"
              :key="s.name"
              class="flex flex-col gap-3 rounded-lg border border-default p-4"
              :class="s.cls"
            >
              <span class="k-label">On {{ s.name }}</span>
              <div class="flex flex-wrap items-center gap-2">
                <UButton
                  color="primary"
                  label="Primary"
                />
                <UButton
                  color="neutral"
                  variant="subtle"
                  label="Subtle"
                />
                <UButton
                  color="error"
                  label="Delete"
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-arrow-right"
                  aria-label="Open"
                />
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-plus"
                  aria-label="Add"
                />
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <span class="k-label">Sizes:</span>
            <UButton
              v-for="sz in BUTTON_SIZES"
              :key="sz"
              :size="sz"
              color="primary"
              :label="`Solid ${sz}`"
            />
            <UButton
              v-for="sz in BUTTON_SIZES"
              :key="`sub-${sz}`"
              :size="sz"
              color="neutral"
              variant="subtle"
              :label="`Subtle ${sz}`"
            />
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Inputs & controls (active vs disabled)"
        icon="i-lucide-text-cursor-input"
      >
        <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div class="flex flex-col gap-4">
            <span class="k-label">Active</span>
            <UFormField
              label="Text input"
              help="Standard outline input on bg-elevated."
            >
              <UInput
                v-model="inputVal"
                placeholder="owner/repo"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Select & SelectMenu">
              <div class="grid grid-cols-2 gap-3">
                <USelect
                  v-model="selectVal"
                  :items="selectItems"
                  class="w-full"
                />
                <USelectMenu
                  v-model="selectVal"
                  :items="selectItems"
                  value-key="value"
                  class="w-full"
                />
              </div>
            </UFormField>
            <UFormField label="Number">
              <UInputNumber
                v-model="numberVal"
                class="w-40"
              />
            </UFormField>
            <UFormField label="Textarea">
              <UTextarea
                v-model="textareaVal"
                :rows="3"
                class="w-full"
              />
            </UFormField>
            <div class="flex flex-col gap-3">
              <span class="text-sm font-medium text-default">Checkbox, Switch & KToggle</span>
              <div class="flex flex-wrap items-center gap-6">
                <UCheckbox
                  v-model="checkboxVal"
                  label="Checked"
                />
                <USwitch
                  v-model="switchVal"
                  label="On"
                />
                <div class="flex items-center gap-2">
                  <KToggle
                    :active="toggleVal"
                    @toggle="toggleVal = !toggleVal"
                  />
                  <span class="text-sm text-default">KToggle</span>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-6">
                <UCheckbox
                  :model-value="false"
                  label="Unchecked"
                />
                <USwitch
                  :model-value="false"
                  label="Off"
                />
                <div class="flex items-center gap-2">
                  <KToggle :active="false" />
                  <span class="text-sm text-default">KToggle off</span>
                </div>
              </div>
            </div>
            <div class="flex flex-col gap-2">
              <span class="text-sm font-medium text-default">Chat prompt</span>
              <UChatPrompt
                v-model="chatPromptVal"
                placeholder="Active chat prompt..."
                :rows="2"
                :autofocus="false"
              >
                <template #footer>
                  <UButton
                    icon="i-lucide-plus"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    aria-label="Attach"
                  />
                  <UChatPromptSubmit
                    :color="chatPromptVal.trim() ? 'primary' : 'neutral'"
                    :variant="chatPromptVal.trim() ? 'solid' : 'ghost'"
                    size="sm"
                    :disabled="!chatPromptVal.trim()"
                  />
                </template>
              </UChatPrompt>
            </div>
          </div>

          <div class="flex flex-col gap-4">
            <span class="k-label">Disabled</span>
            <UFormField
              label="Text input"
              help="Drops back to bg-default with ring-muted."
            >
              <UInput
                model-value="Read-only value"
                disabled
                class="w-full"
              />
            </UFormField>
            <UFormField label="Select & SelectMenu">
              <div class="grid grid-cols-2 gap-3">
                <USelect
                  model-value="craftcms"
                  :items="selectItems"
                  disabled
                  class="w-full"
                />
                <USelectMenu
                  model-value="craftcms"
                  :items="selectItems"
                  value-key="value"
                  disabled
                  class="w-full"
                />
              </div>
            </UFormField>
            <UFormField label="Number">
              <UInputNumber
                :model-value="30"
                disabled
                class="w-40"
              />
            </UFormField>
            <UFormField label="Textarea">
              <UTextarea
                model-value="Disabled textarea content."
                :rows="3"
                disabled
                class="w-full"
              />
            </UFormField>
            <div class="flex flex-col gap-3">
              <span class="text-sm font-medium text-default">Checkbox, Switch & KToggle</span>
              <div class="flex flex-wrap items-center gap-6">
                <UCheckbox
                  :model-value="true"
                  label="Checked"
                  disabled
                />
                <USwitch
                  :model-value="true"
                  label="On"
                  disabled
                />
                <div class="flex items-center gap-2">
                  <KToggle
                    :active="true"
                    disabled
                  />
                  <span class="text-sm text-dimmed">KToggle</span>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-6">
                <UCheckbox
                  :model-value="false"
                  label="Unchecked"
                  disabled
                />
                <USwitch
                  :model-value="false"
                  label="Off"
                  disabled
                />
                <div class="flex items-center gap-2">
                  <KToggle
                    :active="false"
                    disabled
                  />
                  <span class="text-sm text-dimmed">KToggle off</span>
                </div>
              </div>
            </div>
            <div class="flex flex-col gap-2">
              <span class="text-sm font-medium text-default">Chat prompt</span>
              <UChatPrompt
                placeholder="Disabled chat prompt..."
                :rows="2"
                :autofocus="false"
                disabled
              >
                <template #footer>
                  <UButton
                    icon="i-lucide-plus"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    aria-label="Attach"
                    disabled
                  />
                  <UChatPromptSubmit
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    disabled
                  />
                </template>
              </UChatPrompt>
            </div>
          </div>
        </div>
      </KPanel>

      <KPanel
        title="Field layout"
        icon="i-lucide-layout-grid"
      >
        <p class="mb-4 max-w-3xl text-xs leading-relaxed text-muted">
          Forms sit in <span class="k-code">k-fields</span>. A field fills the row unless it carries
          <span class="k-code">k-field-25</span>, <span class="k-code">k-field-50</span> or
          <span class="k-code">k-field-75</span>; the widths of a row add up to 100 and fields stack once the form gets narrow.
          Every gap is 16px. A description sits below its field (<span class="k-code">help</span>). An element with
          <span class="k-code">k-field-break</span> starts a new row, an <span class="k-code">hr</span> separates groups and a headline names them.
        </p>
        <div class="k-fields">
          <UFormField
            label="50"
            help="A description always sits below the field."
            class="k-field-50"
          >
            <UInput
              placeholder="k-field-50"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="25"
            class="k-field-25"
          >
            <UInput
              placeholder="k-field-25"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="25"
            class="k-field-25"
          >
            <UInput
              placeholder="k-field-25"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="75"
            class="k-field-75"
          >
            <UInput
              placeholder="k-field-75"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="25"
            class="k-field-25"
          >
            <UInput
              placeholder="k-field-25"
              class="w-full"
            />
          </UFormField>
          <hr class="border-muted">
          <h3 class="text-sm font-medium text-highlighted">
            Headline
          </h3>
          <UFormField
            label="50"
            class="k-field-50"
          >
            <UInput
              placeholder="k-field-50"
              class="w-full"
            />
          </UFormField>
          <span class="k-field-break" />
          <UFormField label="100 after a break">
            <UInput
              placeholder="No width class"
              class="w-full"
            />
          </UFormField>
        </div>
      </KPanel>

      <KPanel
        title="Chat message preview"
        icon="i-lucide-message-square"
      >
        <div class="flex flex-col gap-2">
          <UChatMessage
            id="ks-user"
            role="user"
            side="right"
            variant="subtle"
            :avatar="{ icon: 'i-lucide-user', alt: 'You' }"
            :parts="[{ type: 'text', text: 'Update Craft CMS to the latest patch release.' }]"
          >
            <template #content>
              <p>Update Craft CMS to the latest patch release.</p>
              <div class="mt-1.5 text-right text-xs text-muted">
                25 Nov, 21:48
              </div>
            </template>
          </UChatMessage>
          <UChatMessage
            id="ks-assistant"
            role="assistant"
            side="left"
            variant="naked"
            :avatar="{ src: '/mascot/knecht-avatar.svg', alt: 'Knecht' }"
            :parts="[{ type: 'text', text: '' }]"
          >
            <template #content>
              <ChatComark :markdown="chatMarkdownSample" />
            </template>
          </UChatMessage>
        </div>
      </KPanel>

      <UModal
        v-model:open="modalOpen"
        title="Sample modal"
        description="Inspect modal surface (bg-default), inputs (bg-elevated) and buttons together."
      >
        <template #body>
          <div class="flex flex-col gap-4">
            <UFormField label="Project name">
              <UInput
                v-model="inputVal"
                class="w-full"
              />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton
                color="neutral"
                variant="subtle"
                label="Cancel"
                @click="modalOpen = false"
              />
              <UButton
                color="primary"
                label="Confirm"
                @click="modalOpen = false"
              />
            </div>
          </div>
        </template>
      </UModal>
    </div>
  </div>
</template>
