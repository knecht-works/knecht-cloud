import { ACTION_KINDS, SEVERITIES } from '@knecht-works/bote'
import type { TriggerFormDef } from '#shared/utils/trigger-form'
import { ACTION_LABELS, PROJECT_MINIMUM } from '#shared/utils/security'

export const securityTriggerForm: TriggerFormDef = [{
  kind: 'advisory',
  label: 'Advisory',
  events: [{ type: 'published', label: 'New advisory', summary: 'new advisory', default: true, hint: 'Starts a run when a newly published advisory affects the project.' }],
  filters: [
    { key: 'severity', label: 'Severity', listedOnly: true, placeholder: 'Pick severities', options: [{ label: '≥ Project minimum', value: PROJECT_MINIMUM }, ...SEVERITIES.map(s => ({ label: s, value: s }))] },
    { key: 'fix', label: 'Fix', listedOnly: true, placeholder: 'Pick how it is fixed', options: ACTION_KINDS.map(k => ({ label: ACTION_LABELS[k], value: k })) },
    { key: 'package', label: 'Package', placeholder: 'craftcms/*, next' },
  ],
  conditions: [{ field: 'severity', op: 'is', values: [PROJECT_MINIMUM] }],
}]
