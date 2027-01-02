import { describe, expect, it } from 'vitest'
import { Linter, type Rule } from 'eslint'
import vueParser from 'vue-eslint-parser'
import * as designRules from '../../eslint/design-rules.mjs'
import * as formRules from '../../eslint/form-rules.mjs'

const RULES = {
  'no-ubadge': designRules.noUBadge,
  'no-umodal': designRules.noUModal,
  'no-ualert': designRules.noUAlert,
  'badge-tone': designRules.badgeTone,
  'inline-link': designRules.inlineLink,
  'spinner': designRules.spinner,
  'inset': designRules.inset,
  'no-shadow': designRules.noShadow,
  'no-uppercase-label': designRules.noUppercaseLabel,
  'type-scale': designRules.typeScale,
  'rare-mono': designRules.rareMono,
  'status-surface': designRules.statusSurface,
  'no-status-dot-with-text': designRules.noStatusDotWithText,
  'no-dashes': designRules.noDashes,
  'hover-fill': designRules.hoverFill,
  'empty-state': designRules.emptyState,
  'setting-row-align': designRules.settingRowAlign,
  'side-column': designRules.sideColumn,
  'help-below': formRules.helpBelow,
  'icon-button': formRules.iconButton,
  'control-row-size': formRules.controlRowSize,
}

function lint(rule: keyof typeof RULES, template: string, options: unknown[] = []) {
  const linter = new Linter({ configType: 'flat' })
  return linter.verify(`<template>${template}</template>`, {
    files: ['**/*.vue'],
    languageOptions: { parser: vueParser },
    plugins: { k: { rules: RULES as Record<string, Rule.RuleModule> } },
    rules: { [`k/${rule}`]: ['error', ...options] },
  }, 'Example.vue').map(m => m.message)
}

describe('knecht-design lint rules', () => {
  it('type-scale allows text-xs to text-2xl', () => {
    expect(lint('type-scale', '<p class="text-xs sm:text-sm text-base text-lg md:text-xl text-2xl text-muted text-sm/5" />')).toEqual([])
    for (const size of ['text-2xs', 'text-2sm', 'text-3xl', 'text-[15px]', 'md:text-4xl']) {
      expect(lint('type-scale', `<p class="${size}" />`), size).toHaveLength(1)
    }
    expect(lint('type-scale', `<p :class="big ? 'text-3xl' : 'text-sm'" />`)).toHaveLength(1)
  })

  it('rare-mono flags mono fonts but leaves the code chip alone', () => {
    expect(lint('rare-mono', '<span class="k-mono" /><span class="font-mono" />')).toHaveLength(2)
    expect(lint('rare-mono', '<span class="k-code" />')).toEqual([])
  })

  it('no-uppercase-label flags uppercase and wide tracking', () => {
    expect(lint('no-uppercase-label', '<span class="uppercase tracking-wider" />')).toHaveLength(2)
    expect(lint('no-uppercase-label', '<span class="tracking-tight" />')).toEqual([])
  })

  it('no-ubadge flags UBadge', () => {
    expect(lint('no-ubadge', '<UBadge label="x" />')).toHaveLength(1)
    expect(lint('no-ubadge', '<KStatusBadge :meta="meta" />')).toEqual([])
  })

  it('no-umodal flags UModal', () => {
    expect(lint('no-umodal', '<UModal title="x" />')).toHaveLength(1)
    expect(lint('no-umodal', '<KModal title="x" />')).toEqual([])
  })

  it('no-ualert flags UAlert', () => {
    expect(lint('no-ualert', '<UAlert color="error" description="x" />')).toHaveLength(1)
    expect(lint('no-ualert', '<KAlertBanner icon="i-lucide-circle-alert">x</KAlertBanner>')).toEqual([])
  })

  it('badge-tone flags inline meta objects on KStatusBadge', () => {
    expect(lint('badge-tone', `<KStatusBadge :meta="{ dot: 'primary', text: 'var(--primary)', label: 'Owner' }" />`)).toHaveLength(1)
    expect(lint('badge-tone', '<KStatusBadge tone="primary" label="Owner" />')).toEqual([])
    expect(lint('badge-tone', '<KStatusBadge :meta="status" />')).toEqual([])
  })

  it('inline-link flags a hand-built underline', () => {
    expect(lint('inline-link', '<NuxtLink to="/x" class="text-default underline underline-offset-2">x</NuxtLink>')).toHaveLength(1)
    expect(lint('inline-link', '<a class="hover:underline">x</a>')).toHaveLength(1)
    expect(lint('inline-link', '<KLink to="/x">x</KLink>')).toEqual([])
  })

  it('spinner flags a hand-built spinning icon', () => {
    expect(lint('spinner', '<UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />')).toHaveLength(1)
    expect(lint('spinner', `<UIcon :class="{ 'animate-spin': busy }" />`)).toHaveLength(1)
    expect(lint('spinner', '<KSpinner class="size-4" />')).toEqual([])
  })

  it('inset flags a hand-built elevated box', () => {
    expect(lint('inset', '<div class="rounded-md border border-default bg-elevated px-3 py-2.5" />')).toHaveLength(1)
    expect(lint('inset', '<KInset class="flex items-center gap-3" />')).toEqual([])
    expect(lint('inset', '<button class="rounded-md border border-default bg-elevated px-3 py-2.5" />')).toEqual([])
    expect(lint('inset', '<div class="flex h-8 rounded-md border border-default bg-elevated pl-2.5 pr-1.5" />')).toEqual([])
  })

  it('no-shadow flags every shadow utility', () => {
    expect(lint('no-shadow', '<div class="rounded-lg shadow-sm hover:shadow-md" />')).toHaveLength(1)
    expect(lint('no-shadow', '<div class="drop-shadow-lg" />')).toHaveLength(1)
    expect(lint('no-shadow', '<div class="shadow-none transition-colors" />')).toEqual([])
  })

  it('status-surface forbids borders on colored surfaces', () => {
    expect(lint('status-surface', '<div class="border border-default bg-(--status-error-bg)" />')).toHaveLength(1)
    expect(lint('status-surface', '<div class="ring ring-default bg-(--primary-bg)" />')).toHaveLength(1)
    expect(lint('status-surface', `<div class="border" :class="on ? 'bg-(--primary-bg)' : 'border-default bg-elevated'" />`)).toHaveLength(1)
    expect(lint('status-surface', `<div class="border" :class="on ? 'border-transparent bg-(--primary-bg)' : 'border-default bg-elevated'" />`)).toEqual([])
    expect(lint('status-surface', '<div class="border border-default bg-elevated" />')).toEqual([])
  })

  it('status-surface forbids gray text on colored surfaces', () => {
    expect(lint('status-surface', '<div class="bg-(--status-amber-bg) text-muted" />')).toHaveLength(1)
    expect(lint('status-surface', '<div class="bg-(--status-amber-bg)"><p class="text-dimmed">x</p></div>')).toHaveLength(1)
    expect(lint('status-surface', '<div class="bg-(--status-amber-bg) text-(--status-amber)"><a class="text-highlighted">x</a></div>')).toEqual([])
  })

  it('no-status-dot-with-text flags a dot next to status text', () => {
    expect(lint('no-status-dot-with-text', '<span><KStatusDot color="error" /> Failed</span>')).toHaveLength(1)
    expect(lint('no-status-dot-with-text', '<span><KStatusDot :color="meta.dot" /><span>{{ statusMeta.label }}</span></span>')).toHaveLength(1)
    expect(lint('no-status-dot-with-text', '<button><KStatusDot color="error" /><UIcon name="i-lucide-chevron-down" /></button>')).toEqual([])
  })

  it('no-dashes flags em and en dashes in copy', () => {
    expect(lint('no-dashes', '<p>Paused \u2014 triggers will not fire</p>')).toHaveLength(1)
    expect(lint('no-dashes', `<p>{{ value ?? '\u2013' }}</p>`)).toHaveLength(1)
    expect(lint('no-dashes', '<!-- Paused \u2014 for now --><p>Paused</p>')).toHaveLength(1)
    expect(lint('no-dashes', '<p>Paused: triggers will not fire</p>')).toEqual([])
  })

  it('hover-fill only allows bg-hover and bg-accented as hover fills', () => {
    expect(lint('hover-fill', '<a class="bg-elevated hover:bg-accented" /><a class="hover:bg-hover group-hover:bg-accented data-highlighted:before:bg-accented" />')).toEqual([])
    for (const cls of ['hover:bg-elevated', 'hover:bg-default', 'enabled:hover:bg-elevated', 'group-hover:bg-base', 'data-highlighted:not-data-disabled:before:bg-elevated']) {
      expect(lint('hover-fill', `<a class="${cls}" />`), cls).toHaveLength(1)
    }
  })

  it('hover-fill lets files with full-width rows opt into bg-elevated', () => {
    expect(lint('hover-fill', '<a class="hover:bg-elevated" />', [{ allowElevated: true }])).toEqual([])
    expect(lint('hover-fill', '<a class="hover:bg-default" />', [{ allowElevated: true }])).toHaveLength(1)
  })

  it('empty-state flags hand-built centered placeholder blocks', () => {
    expect(lint('empty-state', '<div class="k-card flex flex-col items-center gap-3 px-6 py-14 text-center" />')).toHaveLength(1)
    expect(lint('empty-state', '<div class="flex flex-col items-center py-8" />')).toHaveLength(1)
    expect(lint('empty-state', '<KEmptyState icon="i-lucide-plug">Nothing here.</KEmptyState>')).toEqual([])
    expect(lint('empty-state', '<div class="flex flex-col items-center gap-2 py-2" /><div class="flex items-center justify-center py-16" />')).toEqual([])
  })

  it('setting-row-align leaves the position of a control to KSettingRow', () => {
    expect(lint('setting-row-align', '<KSettingRow><div class="flex @2xl:justify-end"><USwitch /></div></KSettingRow>')).toHaveLength(1)
    expect(lint('setting-row-align', '<KSettingRow><UButton class="ml-auto" label="Delete" /></KSettingRow>')).toHaveLength(1)
    expect(lint('setting-row-align', '<KSettingRow><UInput class="w-full" /></KSettingRow><div class="flex justify-end" />')).toEqual([])
  })

  it('side-column points a page with a column to KSideColumn', () => {
    expect(lint('side-column', '<div class="grid lg:grid-cols-[minmax(0,1fr)_clamp(300px,25vw,500px)]" />')).toHaveLength(1)
    expect(lint('side-column', '<div class="grid lg:grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-2" /><KSideColumn />')).toEqual([])
  })

  it('help-below keeps field descriptions under the field', () => {
    expect(lint('help-below', '<UFormField label="Name" help="Shown on the card." />')).toEqual([])
    expect(lint('help-below', '<UFormField label="Name" hint="Optional" />')).toHaveLength(1)
    expect(lint('help-below', '<UFormField label="Name" :description="text" />')).toHaveLength(1)
  })

  it('icon-button flags a UButton that shows only an icon', () => {
    expect(lint('icon-button', '<UButton icon="i-lucide-x" aria-label="Close" />')).toHaveLength(1)
    expect(lint('icon-button', '<UButton :icon="icon" />')).toHaveLength(1)
    expect(lint('icon-button', '<UButton label="Save" />')).toEqual([])
    expect(lint('icon-button', '<UButton label="Open" trailing-icon="i-lucide-arrow-right" />')).toEqual([])
    expect(lint('icon-button', '<KIconButton icon="i-lucide-x" label="Close" />')).toEqual([])
  })

  it('control-row-size knows the smaller default of KIconButton', () => {
    expect(lint('control-row-size', '<div class="flex"><UInput /><KIconButton icon="i-lucide-x" label="Remove" /></div>')).toHaveLength(1)
    expect(lint('control-row-size', '<div class="flex"><UInput /><KIconButton icon="i-lucide-x" label="Remove" size="md" /></div>')).toEqual([])
  })
})
