#!/usr/bin/env node
// Usage: check-commit-msg.mjs <message-file>   (git commit-msg hook)
//        check-commit-msg.mjs --range <base>..<head>   (CI)
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const TYPES = ['feat', 'fix', 'chore', 'refactor', 'test', 'docs', 'ci']
const HEADER = new RegExp(`^(${TYPES.join('|')})(\\([a-z0-9-]+\\))?!?: \\S`)

export function commitProblems(message) {
  const lines = message.split(/^# -+ >8 -+$/m)[0].split('\n').filter(l => !l.startsWith('#'))
  const subject = lines[0] ?? ''
  const problems = []
  if (/^((fixup|squash|amend)! |Merge |Revert ")/.test(subject)) return problems
  if (!HEADER.test(subject)) problems.push(`Subject must be "<type>: <subject>" with type one of ${TYPES.join(', ')}.`)
  if (/^(feat|fix)\b/.test(subject) && subject.length >= 90) problems.push(`feat/fix subject is ${subject.length} characters, keep it under 90 (details go in the body).`)
  if (/^(feat|fix)[^:]*: [a-z]/.test(subject)) problems.push('feat/fix subjects are user-facing sentences: start with a capital letter.')
  if (/[\u2014]|\s\u2013\s/.test(lines.join('\n'))) problems.push('No em-dashes (or en-dash substitutes) in commit messages.')
  if (/^co-authored-by:.*(claude|anthropic)/im.test(message) || /generated with \[?claude/i.test(message)) problems.push('No Claude/Anthropic attribution in commit messages.')
  return problems
}

function report(label, message) {
  const problems = commitProblems(message)
  for (const p of problems) console.error(`${label}: ${p}`)
  return problems.length
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [arg, range] = process.argv.slice(2)
  let failures = 0
  if (arg === '--range') {
    const shas = execFileSync('git', ['rev-list', '--no-merges', range], { encoding: 'utf8' }).split('\n').filter(Boolean)
    for (const sha of shas) failures += report(sha.slice(0, 8), execFileSync('git', ['log', '-1', '--format=%B', sha], { encoding: 'utf8' }))
  }
  else {
    failures += report('commit message', readFileSync(arg, 'utf8'))
  }
  process.exit(failures ? 1 : 0)
}
