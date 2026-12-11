import { describe, expect, it } from 'vitest'
import { agentConfigIssues, extractAgentCatalog, matchCommand, mergeAgentCatalogs, parseSlashCommand, referencedSkills, skillHint, stripLeadingMentions } from '#shared/utils/agent-config'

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

  it('lists skills by their frontmatter name, ignoring files next to SKILL.md', () => {
    const global = extractAgentCatalog([
      ['skills/changelog/SKILL.md', '---\nname: changelog\ndescription: Writes a changelog\n---\n'],
      ['skills/changelog/references/template.md', '# template'],
      ['skills/folder-name/SKILL.md', '---\ndescription: No name field\n---\n'],
      ['skills/codename/SKILL.md', '---\ndescription: Global codename\n---\n'],
    ], 'global')
    const project = extractAgentCatalog([
      ['skills/codename/SKILL.md', '---\ndescription: Project codename\n---\n'],
    ], 'project')

    expect(mergeAgentCatalogs(global, project).skills).toEqual([
      { name: 'changelog', description: 'Writes a changelog', source: 'global' },
      { name: 'codename', description: 'Project codename', source: 'project' },
      { name: 'folder-name', description: 'No name field', source: 'global' },
    ])
  })
})

describe('parseSlashCommand', () => {
  it('parses a leading /name and trimmed arguments', () => {
    expect(parseSlashCommand('/review src/auth.ts "edge cases"')).toEqual({ name: 'review', args: 'src/auth.ts "edge cases"' })
    expect(parseSlashCommand('/git/commit')).toEqual({ name: 'git/commit', args: '' })
    expect(parseSlashCommand('not a command')).toBeNull()
  })
})

describe('matchCommand & stripLeadingMentions', () => {
  const catalog = { commands: [{ name: 'todo', description: '', source: 'global' as const }], agents: [], skills: [] }

  it('runs only known commands', () => {
    expect(matchCommand(catalog, '/todo in src')).toEqual({ name: 'todo', args: 'in src' })
    expect(matchCommand(catalog, '/unknown')).toBeNull()
    expect(matchCommand(catalog, 'please /todo')).toBeNull()
  })

  it('finds a command behind the mentions a comment opens with', () => {
    expect(matchCommand(catalog, stripLeadingMentions('@Knecht /todo'))).toEqual({ name: 'todo', args: '' })
    expect(matchCommand(catalog, stripLeadingMentions('@knecht-bot @alice /todo now'))).toEqual({ name: 'todo', args: 'now' })
    expect(stripLeadingMentions('Hey @Knecht /todo')).toBe('Hey @Knecht /todo')
  })
})

describe('referencedSkills & skillHint', () => {
  const skills = ['changelog', 'codename']

  it('finds known /skills anywhere in the text, once each', () => {
    expect(referencedSkills('/changelog for this branch', skills)).toEqual(['changelog'])
    expect(referencedSkills('write it with /changelog, then /codename. Again /changelog', skills)).toEqual(['changelog', 'codename'])
    expect(referencedSkills('line one\n/codename', skills)).toEqual(['codename'])
  })

  it('leaves paths, unknown names and glued slashes as text', () => {
    expect(referencedSkills('look in /changelog/old and /var/www', skills)).toEqual([])
    expect(referencedSkills('and/changelog or /unknown', skills)).toEqual([])
  })

  it('tells the agent to load each named skill', () => {
    expect(skillHint([])).toBe('')
    expect(skillHint(['changelog'])).toContain('`changelog`')
    expect(skillHint(['changelog', 'codename'])).toContain('`changelog`, `codename`')
  })
})
