import withNuxt from './.nuxt/eslint.config.mjs'
import { buttonClasses, buttonVariant, controlRowSize, defaultControlSize, iconOrLabel, labeledControl, themedOnly } from './eslint/form-rules.mjs'
import { neutralTokens } from './eslint/color-rules.mjs'
import { noDashes, noStatusDotWithText, noUBadge, noUppercaseLabel, rareMono, statusSurface, typeScale } from './eslint/design-rules.mjs'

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

export default withNuxt(
  // The Claude Design handoff bundle (HTML/CSS/JS prototypes) is reference
  // material, not part of the app, so keep it out of linting.
  {
    ignores: ['knecht-dashboard/**'],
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
    files: ['app/**/*.vue'],
    plugins: { 'knecht-forms': { rules: { 'button-classes': buttonClasses, 'button-variant': buttonVariant, 'control-row-size': controlRowSize, 'default-control-size': defaultControlSize, 'icon-or-label': iconOrLabel, 'labeled-control': labeledControl, 'themed-only': themedOnly } } },
    rules: { 'vue/no-undef-components': 'error', 'knecht-forms/button-classes': 'error', 'knecht-forms/button-variant': 'error', 'knecht-forms/control-row-size': 'error', 'knecht-forms/default-control-size': 'error', 'knecht-forms/icon-or-label': 'error', 'knecht-forms/labeled-control': 'error', 'knecht-forms/themed-only': 'error' },
  },
  {
    files: ['app/**/*.{ts,vue}'],
    plugins: {
      'knecht-colors': { rules: { 'neutral-tokens': neutralTokens } },
      'knecht-design': { rules: { 'no-ubadge': noUBadge, 'no-uppercase-label': noUppercaseLabel, 'type-scale': typeScale, 'rare-mono': rareMono, 'status-surface': statusSurface, 'no-status-dot-with-text': noStatusDotWithText, 'no-dashes': noDashes } },
    },
    rules: {
      'knecht-colors/neutral-tokens': 'error',
      'knecht-design/no-ubadge': 'error',
      'knecht-design/no-uppercase-label': 'error',
      'knecht-design/type-scale': 'error',
      'knecht-design/rare-mono': 'error',
      'knecht-design/status-surface': 'error',
      'knecht-design/no-status-dot-with-text': 'error',
      'knecht-design/no-dashes': 'error',
    },
  },
  {
    // Nuxt UI base theme keeps text-base/5 on mobile inputs so iOS Safari does not auto-zoom on focus.
    files: ['app/app.config.ts'],
    rules: { 'knecht-design/type-scale': 'off' },
  },
  {
    // Rare display headings and KPI values are the only places allowed to use text-2xl.
    files: ['app/components/KLogo.vue', 'app/components/KTopBar.vue', 'app/components/KMetric.vue'],
    rules: { 'knecht-design/type-scale': ['error', { allow2xl: true }] },
  },
  {
    // Monospace is strictly reserved for code editors, logs, diffs, URLs, slash commands, and variable paths.
    files: [
      'app/components/KCodeInput.vue',
      'app/components/KLogView.vue',
      'app/components/KRunLog.vue',
      'app/components/KPreviewBrowser.vue',
      'app/components/KRunFollowupChat.vue',
      'app/components/chat/ToolRow.vue',
      'app/components/workflow/CodeEditor.vue',
      'app/components/workflow/VarField.vue',
      'app/components/workflow/StepSettings.vue',
      'app/components/workflow/StepList.vue',
    ],
    rules: { 'knecht-design/rare-mono': 'off' },
  },
  {
    // Dev-only design system showcase demonstrates tokens and display sizes.
    files: ['app/pages/kitchen-sink.vue'],
    rules: {
      'knecht-design/type-scale': ['error', { allow2xl: true }],
      'knecht-design/rare-mono': 'off',
    },
  },
  {
    // The compact editors: trigger conditions, the workflow editor and the chat model picker.
    files: ['app/components/KTriggerForm.vue', 'app/components/workflow/**/*.vue', 'app/pages/workflows/[[]id].vue', 'app/components/chat/ModelPicker.vue'],
    rules: { 'knecht-forms/default-control-size': 'off' },
  },
  {
    // The field components define their look once and are labeled by the UFormField around them.
    files: ['app/components/{KSecretField,KCodeInput,KPasswordInput,KUnitInput}.vue', 'app/components/chat/ModelPicker.vue'],
    rules: { 'knecht-forms/labeled-control': 'off', 'knecht-forms/themed-only': 'off' },
  },
)
