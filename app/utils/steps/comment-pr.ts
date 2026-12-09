import { defineStep } from '~/utils/steps/define'

export const commentPrStep = defineStep({
  type: 'comment-pr',
  label: 'Comment on pull request',
  hint: 'Comment on the session\'s pull request',
  kind: 'out',
  icon: 'i-lucide-message-square',
  group: 'Output',
  fields: [
    { key: 'body', label: 'Comment', input: 'textarea', rows: 3, required: true, vars: true, placeholder: 'Run {{ run.id }} pushed more changes.' },
  ],
  outputs: [
    { path: 'url', hint: 'The comment' },
  ],
  make: () => ({ type: 'comment-pr', body: '' }),
  meta: step => ({ detail: step.body }),
})
