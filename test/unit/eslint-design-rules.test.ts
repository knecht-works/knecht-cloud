import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import vueParser from 'vue-eslint-parser'
// @ts-expect-error plain ESLint rule module without types
import * as designRules from '../../eslint/design-rules.mjs'
// @ts-expect-error plain ESLint rule module without types
import * as formRules from '../../eslint/form-rules.mjs'

const RULES = {
  'no-ubadge': designRules.noUBadge,
  'no-uppercase-label': designRules.noUppercaseLabel,
  'type-scale': designRules.typeScale,
  'rare-mono': designRules.rareMono,
  'status-surface': designRules.statusSurface,
  'no-status-dot-with-text': designRules.noStatusDotWithText,
  'no-dashes': designRules.noDashes,
  'hover-fill': designRules.hoverFill,
  'help-below': formRules.helpBelow,
}

function lint(rule: keyof typeof RULES, template: string, options: unknown[] = []) {
  const linter = new Linter({ configType: 'flat' })
  return linter.verify(`<template>${template}</template>`, {
    files: ['**/*.vue'],
    languageOptions: { parser: vueParser },
    plugins: { k: { rules: RULES } },
    rules: { [`k/${rule}`]: ['error', ...options] },
  }, 'Example.vue').map(m => m.message)
}

describe('knecht-design lint rules', () => {
  it('type-scale allows only text-xs, text-sm and text-xl', () => {
    expect(lint('type-scale', '<p class="text-xs sm:text-sm text-xl text-muted text-sm/5" />')).toEqual([])
    for (const size of ['text-2xs', 'text-2sm', 'text-base', 'text-lg', 'text-3xl', 'text-[15px]', 'md:text-lg']) {
      expect(lint('type-scale', `<p class="${size}" />`), size).toHaveLength(1)
    }
    expect(lint('type-scale', `<p :class="big ? 'text-lg' : 'text-sm'" />`)).toHaveLength(1)
  })

  it('type-scale reserves text-2xl for files that opt in', () => {
    expect(lint('type-scale', '<h1 class="text-2xl" />')).toHaveLength(1)
    expect(lint('type-scale', '<h1 class="text-2xl" />', [{ allow2xl: true }])).toEqual([])
    expect(lint('type-scale', '<h2 class="text-lg" /><p class="text-base" />', [{ allow: ['text-lg'] }])).toHaveLength(1)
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
    expect(lint('no-dashes', '<p>Paused — triggers will not fire</p>')).toHaveLength(1)
    expect(lint('no-dashes', `<p>{{ value ?? '–' }}</p>`)).toHaveLength(1)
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

  it('help-below keeps field descriptions under the field', () => {
    expect(lint('help-below', '<UFormField label="Name" help="Shown on the card." />')).toEqual([])
    expect(lint('help-below', '<UFormField label="Name" hint="Optional" />')).toHaveLength(1)
    expect(lint('help-below', '<UFormField label="Name" :description="text" />')).toHaveLength(1)
  })
})
