import { describe, expect, it } from 'vitest'
import {
  callsAgent,
  aiOutputFields,
  ensureStepIds,
  isDerivedStepId,
  parseAiOutputSpec,
  renameStepReferences,
  stepsInclude,
  stepTreeDepth,
  type Step,
  slugifyStepId,
} from '#shared/utils/workflow'

describe('ensureStepIds', () => {
  it('returns a fully-idd tree untouched and keeps valid ids on partial backfill', () => {
    const complete: Step[] = [{ type: 'bash', id: 'mine', command: 'a' }]
    expect(ensureStepIds(complete)).toBe(complete)
    const partial = ensureStepIds([
      { type: 'bash', id: 'mine', command: 'a' },
      { type: 'bash', command: 'b' },
    ])
    expect(partial.map(s => s.id)).toEqual(['mine', 'bash'])
  })
})

describe('slugifyStepId / isDerivedStepId', () => {
  it('slugs GitHub-Actions style, handling accents, digits and empty results', () => {
    expect(slugifyStepId('Run Lighthouse')).toBe('run_lighthouse')
    expect(slugifyStepId('Prüfe Übersicht')).toBe('prufe_ubersicht')
    expect(slugifyStepId('3rd check')).toBe('s_3rd_check')
    expect(slugifyStepId('🎉')).toBe('')
  })
  it('recognizes derived ids including collision suffixes', () => {
    expect(isDerivedStepId('run_lighthouse', 'Run Lighthouse')).toBe(true)
    expect(isDerivedStepId('run_lighthouse_2', 'Run Lighthouse')).toBe(true)
    expect(isDerivedStepId('my_custom_id', 'Run Lighthouse')).toBe(false)
  })
  it('takes only a whole number after the slug as a collision suffix', () => {
    expect(isDerivedStepId('build_12', 'Build')).toBe(true)
    expect(isDerivedStepId('build_2x', 'Build')).toBe(false)
    expect(isDerivedStepId('build_x2', 'Build')).toBe(false)
    expect(isDerivedStepId('other_12', 'Build')).toBe(false)
  })
})

describe('renameStepReferences', () => {
  it('rewrites references in params, if conditions and composite bodies', () => {
    const steps: Step[] = [
      { type: 'bash', id: 'old', command: 'echo x' },
      {
        type: 'if',
        id: 'gate',
        conditions: [[{ left: '{{ steps.old.stdout }}', op: 'eq', right: '{{steps.old.exitCode}}' }]],
        then: [{ type: 'bash', id: 'inner', command: 'echo {{ steps.old.stdout }}' }],
        else: [],
      },
      { type: 'bash', id: 'tail', command: 'echo {{ steps.older.stdout }}' },
    ]
    renameStepReferences(steps, 'old', 'fresh')
    const gate = steps[1] as Extract<Step, { type: 'if' }>
    expect(gate.conditions[0]![0]!.left).toBe('{{ steps.fresh.stdout }}')
    expect(gate.conditions[0]![0]!.right).toBe('{{steps.fresh.exitCode}}')
    expect((gate.then[0] as Extract<Step, { type: 'bash' }>).command).toBe('echo {{ steps.fresh.stdout }}')
    expect((steps[2] as Extract<Step, { type: 'bash' }>).command).toBe('echo {{ steps.older.stdout }}')
  })
})

describe('stepsInclude', () => {
  it('finds a step type inside composite bodies', () => {
    const steps = [
      { type: 'loop', items: '2', steps: [{ type: 'if', conditions: [], then: [], else: [{ type: 'ddev-start' }] }] },
    ] as Step[]
    expect(stepsInclude(steps, 'ddev-start')).toBe(true)
    expect(stepsInclude(steps, 'ai')).toBe(false)
  })
})

describe('callsAgent', () => {
  const calls = (prompt: string) => callsAgent([{ type: 'loop', items: '', steps: [{ type: 'ai', prompt }] }], 'reviewer')

  it('finds the name in nested prompts, but not inside another word or code', () => {
    expect(calls('Ask @reviewer, then stop.')).toBe(true)
    expect(['Ask @reviewer-two', 'mail me@reviewer', 'run `@reviewer`', 'reviewer'].map(calls)).toEqual([false, false, false, false])
  })

  it('ignores steps that are not sent to an agent', () => {
    expect(callsAgent([{ type: 'bash', command: 'echo @reviewer' }], 'reviewer')).toBe(false)
  })

  it('reads a draft whose ai step has no prompt yet', () => {
    expect(callsAgent([{ type: 'ai' } as Step], 'reviewer')).toBe(false)
  })
})

describe('stepTreeDepth', () => {
  it('counts nesting through composite children', () => {
    expect(stepTreeDepth([{ type: 'bash', id: 'a', command: 'x' }])).toBe(1)
    expect(stepTreeDepth([
      {
        type: 'loop',
        items: '2',
        steps: [{ type: 'if', conditions: [], then: [{ type: 'bash', command: 'x' }], else: [] }],
      },
    ] as Step[])).toBe(3)
  })
})

describe('parseAiOutputSpec', () => {
  it('throws on malformed lines and on an empty spec', () => {
    expect(() => parseAiOutputSpec('summary')).toThrow(/expected 'name: type'/)
    expect(() => parseAiOutputSpec('summary: text')).toThrow(/Invalid type 'text'/)
    expect(() => parseAiOutputSpec('bad name: string')).toThrow(/Invalid output field name/)
    expect(() => parseAiOutputSpec('\n  \n')).toThrow(/no fields/)
  })
})

describe('aiOutputFields', () => {
  it('keeps the valid fields of a spec that is still being typed and skips the rest', () => {
    expect(aiOutputFields('summary: string\nscore: num\n\nbad name: string\ntags: string[]')).toEqual([
      { name: 'summary', type: 'string' },
      { name: 'tags', type: 'string[]' },
    ])
  })
})
