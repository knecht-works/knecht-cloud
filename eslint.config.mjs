import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import withNuxt from './.nuxt/eslint.config.mjs'
import { buttonClasses, buttonVariant, controlRowSize, defaultControlSize, iconButton, iconOrLabel, labeledControl, themedOnly, helpBelow } from './eslint/form-rules.mjs'
import { neutralTokens } from './eslint/color-rules.mjs'
import { badgeTone, emptyState, hoverFill, inlineLink, inset, noShadow, noDashes, noStatusDotWithText, noUAlert, noUBadge, noUModal, noUppercaseLabel, rareMono, settingRowAlign, sideColumn, spinner, statusSurface, typeScale } from './eslint/design-rules.mjs'

const knechtDesign = { rules: { 'no-ubadge': noUBadge, 'badge-tone': badgeTone, 'inline-link': inlineLink, 'spinner': spinner, 'inset': inset, 'no-shadow': noShadow, 'no-umodal': noUModal, 'no-ualert': noUAlert, 'no-uppercase-label': noUppercaseLabel, 'type-scale': typeScale, 'rare-mono': rareMono, 'status-surface': statusSurface, 'no-status-dot-with-text': noStatusDotWithText, 'no-dashes': noDashes, 'hover-fill': hoverFill, 'empty-state': emptyState, 'setting-row-align': settingRowAlign, 'side-column': sideColumn } }

// ESLint's cache only notices a changed rule through its plugin's version.
const ruleFiles = globSync(fileURLToPath(new URL('./{eslint.config,eslint/*}.mjs', import.meta.url))).sort()
const rulesVersion = createHash('sha256').update(ruleFiles.map(file => readFileSync(file, 'utf8')).join('')).digest('hex')

// Every query goes through a store, so live updates cannot be skipped.
const storeQueries = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!/(^|\/)db(\/index)?$/.test(node.source.value)) return
        const imported = node.specifiers.find(s => s.type === 'ImportSpecifier' && s.imported.name === 'db' && s.importKind !== 'type')
        if (imported) context.report({ node: imported, message: 'Query the database through a store in server/stores.' })
      },
    }
  },
}

// A session cookie counts only while its member exists and has not changed the password, which only member-session.ts checks.
const memberSessions = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      ImportSpecifier(node) {
        if (!['getUserSession', 'requireUserSession', 'getSession', 'useSession', 'unsealSession'].includes(node.imported.name)) return
        context.report({ node, message: 'Read the login with requireMember or sessionMember from #server/utils/member-session.' })
      },
    }
  },
}

// The Vue defaults plus KLink: it sits inside sentences, a line break in it would render as a space under the underline.
const INLINE_TAGS = ['pre', 'textarea', 'router-link', 'RouterLink', 'nuxt-link', 'NuxtLink', 'u-link', 'ULink', 'KLink', 'a', 'abbr', 'audio', 'b', 'bdi', 'bdo', 'canvas', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'iframe', 'ins', 'kbd', 'label', 'map', 'mark', 'noscript', 'object', 'output', 'picture', 'q', 'ruby', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'svg', 'time', 'u', 'var', 'video']

export default withNuxt(
  // The Claude Design handoff bundle (HTML/CSS/JS prototypes) is reference
  // material, not part of the app, so keep it out of linting.
  {
    ignores: ['knecht-dashboard/**'],
  },
  {
    plugins: { 'knecht-rules': { meta: { name: 'knecht-rules', version: rulesVersion } } },
  },
  {
    files: ['app/**/*.{ts,vue}', 'server/**/*.ts'],
    // drizzle-kit loads the schema without aliases; CONTEXT.md sits outside every alias.
    ignores: ['**/*.d.ts', 'server/db/schema.ts', 'server/tools/knowledge.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { regex: '^\\.\\.?/', message: 'Import project code through ~, #server or #shared.' },
        { regex: '^(#app|#build)(/|$)', message: 'Import what Nuxt provides from #imports.' },
        { regex: '^~~/', message: 'Import shared code through #shared.' },
      ] }],
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { regex: '^(\\.\\./)+(app|server|shared)/', message: 'Import project code through ~, #server or #shared.' },
      ] }],
    },
  },
  {
    files: ['server/**/*.ts'],
    ignores: ['server/stores/**', 'server/db/**'],
    plugins: { knecht: { rules: { 'store-queries': storeQueries } } },
    rules: { 'knecht/store-queries': 'error' },
  },
  {
    files: ['server/**/*.ts'],
    ignores: ['server/utils/member-session.ts'],
    plugins: { 'knecht-auth': { rules: { 'member-sessions': memberSessions } } },
    rules: { 'knecht-auth/member-sessions': 'error' },
  },
  {
    files: ['server/**/*.ts', 'shared/**/*.ts'],
    plugins: { 'knecht-design': knechtDesign },
    rules: { 'knecht-design/no-dashes': 'error' },
  },
  {
    files: ['app/**/*.vue'],
    plugins: { 'knecht-forms': { rules: { 'button-classes': buttonClasses, 'button-variant': buttonVariant, 'help-below': helpBelow, 'control-row-size': controlRowSize, 'default-control-size': defaultControlSize, 'icon-or-label': iconOrLabel, 'icon-button': iconButton, 'labeled-control': labeledControl, 'themed-only': themedOnly } } },
    rules: { 'vue/no-undef-components': 'error', 'knecht-forms/button-classes': 'error', 'knecht-forms/button-variant': 'error', 'knecht-forms/help-below': 'error', 'knecht-forms/control-row-size': 'error', 'knecht-forms/default-control-size': 'error', 'knecht-forms/icon-or-label': 'error', 'knecht-forms/icon-button': 'error', 'knecht-forms/labeled-control': 'error', 'knecht-forms/themed-only': 'error' },
  },
  {
    files: ['app/**/*.{ts,vue}'],
    plugins: {
      'knecht-colors': { rules: { 'neutral-tokens': neutralTokens } },
      'knecht-design': knechtDesign,
    },
    rules: {
      'knecht-colors/neutral-tokens': 'error',
      'knecht-design/no-ubadge': 'error',
      'knecht-design/no-umodal': 'error',
      'knecht-design/no-ualert': 'error',
      'knecht-design/badge-tone': 'error',
      'knecht-design/inline-link': 'error',
      'knecht-design/spinner': 'error',
      'knecht-design/inset': 'error',
      'knecht-design/no-shadow': 'error',
      'knecht-design/no-uppercase-label': 'error',
      'knecht-design/type-scale': 'error',
      'knecht-design/rare-mono': 'error',
      'knecht-design/status-surface': 'error',
      'knecht-design/no-status-dot-with-text': 'error',
      'knecht-design/no-dashes': 'error',
      'knecht-design/hover-fill': 'error',
      'knecht-design/empty-state': 'error',
      'knecht-design/setting-row-align': 'error',
      'knecht-design/side-column': 'error',
    },
  },
  {
    files: ['app/components/KEmptyState.vue'],
    rules: { 'knecht-design/empty-state': 'off' },
  },
  {
    files: ['app/components/KSideColumn.vue'],
    rules: { 'knecht-design/side-column': 'off' },
  },
  {
    files: ['app/**/*.vue'],
    rules: {
      'vue/multiline-html-element-content-newline': ['error', { ignoreWhenEmpty: true, ignores: INLINE_TAGS, allowEmptyLines: false }],
      'vue/singleline-html-element-content-newline': ['error', { ignoreWhenNoAttributes: true, ignoreWhenEmpty: true, ignores: INLINE_TAGS, externalIgnores: [] }],
    },
  },
  {
    files: ['app/components/KModal.vue', 'app/components/chat/Lightbox.vue'],
    rules: { 'knecht-design/no-umodal': 'off' },
  },
  {
    files: ['app/components/KIconButton.vue'],
    rules: { 'knecht-forms/icon-button': 'off' },
  },
  {
    files: ['app/components/KSpinner.vue'],
    rules: { 'knecht-design/spinner': 'off' },
  },
  {
    files: ['app/components/KLink.vue'],
    rules: { 'knecht-design/inline-link': 'off' },
  },
  {
    files: ['app/components/KInset.vue'],
    rules: { 'knecht-design/inset': 'off' },
  },
  {
    // Monospace is strictly reserved for code editors, logs, diffs, URLs, slash commands, and variable paths.
    files: [
      'app/components/KCodeInput.vue',
      'app/components/KLogView.vue',
      'app/components/KRunLog.vue',
      'app/components/KPreviewBrowser.vue',
      'app/components/KPromptPicker.vue',
      'app/components/KSetupPreview.vue',
      'app/components/KSetupResult.vue',
      'app/components/chat/ToolRow.vue',
      'app/components/workflow/CodeEditor.vue',
      'app/components/workflow/StepSettings.vue',
      'app/components/workflow/StepList.vue',
      'app/components/workflow/VarPicker*.vue',
    ],
    rules: { 'knecht-design/rare-mono': 'off' },
  },
  {
    // Full-width rows (table rows, list rows, drawer rows) are the only places allowed to hover with bg-elevated.
    files: [
      'app/components/KTableRow.vue',
      'app/components/KSecurityIssueList.vue',
      'app/pages/sessions/index.vue',
      'app/pages/projects/\\[id\\]/index.vue',
      'app/components/KKnechtUses.vue',
      'app/pages/workflows/\\[id\\].vue',
    ],
    rules: { 'knecht-design/hover-fill': ['error', { allowElevated: true }] },
  },
  {
    // Dev-only design system showcase demonstrates tokens and display sizes.
    files: ['app/pages/kitchen-sink/*.vue'],
    rules: {
      'knecht-design/hover-fill': ['error', { allowElevated: true }],
      'knecht-design/rare-mono': 'off',
      'knecht-design/inset': 'off',
    },
  },
  {
    // The compact editors: trigger conditions, the workflow editor and the chat model picker.
    files: ['app/components/KTriggerForm.vue', 'app/components/workflow/**/*.vue', 'app/pages/workflows/[[]id].vue', 'app/components/chat/ModelPicker.vue'],
    rules: { 'knecht-forms/default-control-size': 'off' },
  },
  {
    // The field components define their look once and are labeled by the UFormField around them.
    files: ['app/components/{KSecretField,KCodeInput,KPasswordInput,KUnitInput,KKnechtNameInput}.vue', 'app/components/chat/ModelPicker.vue'],
    rules: { 'knecht-forms/labeled-control': 'off', 'knecht-forms/themed-only': 'off' },
  },
)
