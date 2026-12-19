import { defineStep } from '~/utils/steps/define'

export const replaceDbBaseStep = defineStep({
  type: 'replace-db-base',
  label: 'Use database for new sessions',
  hint: 'Replace the project\'s database dump with this session\'s database',
  kind: 'out',
  icon: 'i-lucide-database',
  group: 'Output',
  fields: [],
  outputs: [],
  make: () => ({ type: 'replace-db-base' }),
  meta: () => ({ detail: 'Replaces the project\'s database dump with this session\'s database' }),
})
