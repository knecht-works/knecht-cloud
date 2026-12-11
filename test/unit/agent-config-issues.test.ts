import { describe, expect, it } from 'vitest'
import { agentConfigIssues } from '#shared/utils/agent-config'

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
