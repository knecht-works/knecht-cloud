import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { commitProblems } from '../../scripts/check-commit-msg.mjs'

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const text = tracked.filter(f => !/\.(png|jpe?g|gif|ico|webp|woff2?|ttf|zip|gz|db|sqlite)$|package-lock\.json$/.test(f))

describe('repo conventions', () => {
  it('has no em-dashes, and no spaced en-dash standing in for one', () => {
    const hits = text.flatMap(f => readFileSync(f, 'utf8').split('\n')
      .map((line, i) => (/\u2014|\s\u2013\s/.test(line) ? `${f}:${i + 1}` : null))
      .filter(Boolean))
    expect(hits).toEqual([])
  })

  it('prefixes top-level components with K', () => {
    const unprefixed = readdirSync('app/components').filter(f => f.endsWith('.vue') && !/^K[A-Z]/.test(f))
    expect(unprefixed).toEqual([])
  })
})

describe('commit messages', () => {
  it.each([
    'feat: Workflows can be exported and imported as YAML',
    'fix(builder): The step list keeps its order after a reload',
    'chore: bump deps',
    'feat!: Triggers need a project link',
    'fixup! refactor: anything goes here',
    'Merge branch \'main\' into feat/x',
    'Revert "feat: Workflows can be exported and imported as YAML"',
    'chore: Tidy\n# ------------------------ >8 ------------------------\n-old \u2014 text\n+Co-Authored-By: Claude',
  ])('accepts %s', msg => expect(commitProblems(msg)).toEqual([]))

  it.each([
    ['update stuff', 'type'],
    ['feat: add serializeWorkflow and workflowDocumentSchema', 'capital'],
    [`fix: ${'A'.repeat(90)}`, 'under 90'],
    ['chore: Tidy up \u2014 again', 'em-dash'],
    ['chore: Tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'attribution'],
  ])('rejects %s', (msg, problem) => {
    expect(commitProblems(msg).join(' ')).toContain(problem)
  })
})
