import { describe, expect, it } from 'vitest'
import { scheduleFormState, triggerConfigIssues, type TriggerConfig, type TriggerFormDef } from '#shared/utils/trigger-form'
import { allOf } from '../helpers/trigger-conditions'

const FORM: TriggerFormDef = [
  {
    kind: 'card',
    label: 'Card',
    events: [
      { type: 'created', label: 'Created', summary: 'created' },
      { type: 'labeled', label: 'Label added', summary: 'label {value}', value: { default: 'go' }, default: true },
      { type: 'moved', label: 'Moved to', summary: 'moved to {value}', value: { options: [{ label: 'Doing', value: 'doing' }, { label: 'Done', value: 'done' }] } },
    ],
    filters: [
      { key: 'board', label: 'Board' },
      { key: 'size', label: 'Size', listedOnly: true, options: [{ label: 'S', value: 's' }, { label: 'L', value: 'l' }] },
    ],
  },
  {
    kind: 'list',
    label: 'List',
    events: [
      { type: 'created', label: 'Created', summary: 'list created' },
      { type: 'entered', label: 'State reached', summary: 'state {value}' },
    ],
    scope: {
      label: 'State',
      requiredBy: ['entered'],
      options: [{ label: 'Any Done', value: 'group:done', summary: 'any "Done" state' }],
      optionsUrl: '/api/states',
    },
    filters: [],
  },
  { kind: 'board', label: 'Board', events: [{ type: 'created', label: 'Created', summary: 'created' }], filters: [] },
]

const card = (event: TriggerConfig['event'], conditions: TriggerConfig['conditions'] = []): TriggerConfig => ({ kind: 'card', event, conditions })
const list = (event: TriggerConfig['event'], scope?: string[]): TriggerConfig => ({ kind: 'list', event, conditions: [], ...(scope ? { scope: { values: scope } } : {}) })

describe('trigger form', () => {
  it.each([
    [{ kind: 'lane', event: { type: 'created' }, conditions: [] }, 'Unknown trigger kind "lane"'],
    [{ kind: 'board', event: { type: 'labeled', values: ['go'] }, conditions: [] }, 'Unknown event "labeled"'],
    [card({ type: 'created', values: ['x'] }), '"Created" takes no value'],
    [card({ type: 'labeled', values: [' '] }), '"Label added" needs a value.'],
    [card({ type: 'moved', values: ['gone'] }), '"gone" is not an option of "Moved to"'],
    [card({ type: 'created' }, allOf({ team: ['a'] })), 'Unknown condition "team"'],
    [card({ type: 'created' }, allOf({ board: ['ops', ''] })), 'Fill in or remove the "Board" condition.'],
    [card({ type: 'created' }, allOf({ size: ['s', 'x*'] })), '"x*" is not an option of "Size"'],
    [{ ...card({ type: 'created' }), scope: { values: ['done'] } }, 'This trigger takes no scope'],
    [list({ type: 'entered' }), '"State reached" needs a state.'],
    [list({ type: 'entered' }, ['Done', ' ']), 'Fill in or remove the "State".'],
  ])('rejects %o', (config, message) => {
    expect(triggerConfigIssues(FORM, config)[0]?.message).toBe(message)
  })
})

describe('scheduleFormState', () => {
  it('gives a new schedule the browser timezone', () => {
    expect(scheduleFormState({}, 'Europe/Berlin')).toEqual({ cron: '0 9 * * *', timezone: 'Europe/Berlin' })
  })
  it('keeps a stored schedule in its timezone, or in server time when it has none', () => {
    expect(scheduleFormState({ cron: '0 7 * * *', timezone: 'America/New_York' }, 'Europe/Berlin')).toEqual({ cron: '0 7 * * *', timezone: 'America/New_York' })
    expect(scheduleFormState({ cron: '0 7 * * *' }, 'Europe/Berlin')).toEqual({ cron: '0 7 * * *', timezone: '' })
  })
})
