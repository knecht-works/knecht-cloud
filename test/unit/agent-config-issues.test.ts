import { describe, expect, it } from 'vitest'
import { agentConfigIssues, extractAgentCatalog, mergeAgentCatalogs, parseSlashCommand } from '#shared/utils/agent-config'

const levels = (path: string, content: string, paths = [path]) => agentConfigIssues(path, content, paths).map(i => i.level)

describe('agentConfigIssues', () => {
  it('refuses opencode.json that is not a JSON object and warns about keys Knecht ignores', () => {
    expect(levels('opencode.json', '{ "agent": ')).toEqual(['error'])
    expect(levels('opencode.json', '[]')).toEqual(['error'])
    expect(levels('opencode.json', '{ "agent": {} }')).toEqual([])
    expect(levels('opencode.json', '{ "$schema": "https://opencode.ai/config.json", "agent": {} }')).toEqual([])
    expect(levels('opencode.json', '{ "mcp": {}, "model": "x/y" }')).toEqual(['warning'])
  })

  it('warns about broken frontmatter', () => {
    const broken = '---\ndescription: [unclosed\n---\n'
    expect(levels('agents/reviewer.md', broken)).toEqual(['warning'])
    expect(levels('commands/review.md', broken)).toEqual(['warning'])
  })

  it('warns that Knecht answers an ask with allow', () => {
    expect(levels('opencode.json', '{ "permission": { "bash": { "git push *": "ask" } } }')).toEqual(['warning'])
    expect(levels('opencode.json', '{ "permissions": [{ "action": "edit", "resource": "*", "effect": "ask" }] }')).toEqual(['warning'])
    expect(levels('opencode.json', '{ "agent": { "build": { "permission": "ask" } } }')).toEqual(['warning'])
    expect(levels('opencode.json', '{ "permission": { "bash": { "git push *": "deny" } } }')).toEqual([])
    expect(levels('agents/build.md', '---\nmode: primary\npermission:\n  edit: ask\n---\n')).toEqual(['warning'])
  })

  it('warns about a skill or subagent without a description', () => {
    expect(levels('skills/changelog/SKILL.md', '---\nname: changelog\n---\n')).toEqual(['warning'])
    expect(levels('skills/changelog/SKILL.md', '---\ndescription: Writes the changelog\n---\n')).toEqual([])
    expect(levels('agents/reviewer.md', 'Review the code.')).toEqual(['warning'])
    expect(levels('agents/build.md', '---\nmode: primary\n---\n')).toEqual([])
  })

  it('warns about a file in skills/ that no SKILL.md reaches', () => {
    expect(levels('skills/changelog/references/template.md', '', ['skills/changelog/SKILL.md', 'skills/changelog/references/template.md'])).toEqual([])
    expect(levels('skills/notes/todo.md', '', ['skills/notes/todo.md'])).toEqual(['warning'])
  })

  it('leaves AGENTS.md and commands without frontmatter alone', () => {
    expect(levels('AGENTS.md', '---\n[')).toEqual([])
    expect(levels('commands/git/commit.md', 'Commit the changes.')).toEqual([])
  })
})

describe('extractAgentCatalog & mergeAgentCatalogs', () => {
  it('extracts commands and subagents from markdown files and opencode.json', () => {
    const catalog = extractAgentCatalog([
      ['opencode.json', JSON.stringify({
        command: { ship: { description: 'Ship it' }, review: { description: 'JSON desc' } },
        agent: {
          build: { mode: 'primary', description: 'Main' },
          qa: { description: 'Runs QA' },
          off: { disable: true, description: 'Disabled' },
        },
      })],
      ['commands/review.md', '---\ndescription: Review changes\n---\nReview $ARGUMENTS'],
      ['commands/git/commit.md', '---\ndescription: Commit cleanly\n---\n'],
      ['agents/reviewer.md', '---\ndescription: Reviews PRs\nmode: subagent\n---\n'],
      ['agents/planner.md', '---\ndescription: Plans work\nmode: primary\n---\n'],
    ], 'global')

    expect(catalog.commands).toEqual([
      { name: 'git/commit', description: 'Commit cleanly', source: 'global' },
      { name: 'review', description: 'Review changes', source: 'global' },
      { name: 'ship', description: 'Ship it', source: 'global' },
    ])
    expect(catalog.agents).toEqual([
      { name: 'qa', description: 'Runs QA', source: 'global' },
      { name: 'reviewer', description: 'Reviews PRs', source: 'global' },
    ])
  })

  it('lets project entries win on the same name and skips reserved Knecht commands', () => {
    const global = extractAgentCatalog([
      ['commands/review.md', '---\ndescription: Global review\n---\n'],
      ['commands/clear.md', '---\ndescription: Shadow attempt\n---\n'],
      ['agents/reviewer.md', '---\ndescription: Global reviewer\n---\n'],
    ], 'global')
    const project = extractAgentCatalog([
      ['commands/review.md', '---\ndescription: Project review\n---\n'],
      ['agents/reviewer.md', '---\ndescription: Project reviewer\n---\n'],
    ], 'project')

    const merged = mergeAgentCatalogs(global, project, ['clear', 'compact', 'pr'])
    expect(merged.commands).toEqual([{ name: 'review', description: 'Project review', source: 'project' }])
    expect(merged.agents).toEqual([{ name: 'reviewer', description: 'Project reviewer', source: 'project' }])
  })
})

describe('parseSlashCommand', () => {
  it('parses a leading /name and trimmed arguments', () => {
    expect(parseSlashCommand('/review src/auth.ts "edge cases"')).toEqual({ name: 'review', args: 'src/auth.ts "edge cases"' })
    expect(parseSlashCommand('/git/commit')).toEqual({ name: 'git/commit', args: '' })
    expect(parseSlashCommand('not a command')).toBeNull()
  })
})
