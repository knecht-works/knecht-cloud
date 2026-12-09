import { describe, expect, it } from 'vitest'
import { listProjectSessionCounts } from '#server/stores/sessions'
import { hasPreviewTarget } from '#server/utils/preview-target'
import { db, schema } from '#server/db'
import { makeProject, makeRun, makeSession } from '../helpers/db'

const env = { webserver: 'nginx-fpm', phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null }
const generated = { ...env, detected: { source: 'generated' as const, fields: {}, warnings: [] } }
const booted = { envState: 'up' as const, tier: 'preview' as const }

function counts(projectId: number) {
  return listProjectSessionCounts().find(c => c.projectId === projectId)
}

describe('listProjectSessionCounts', () => {
  it('counts a booted session as live only when it has a preview target', () => {
    const ddev = makeProject()
    const bare = makeProject({ ddevEnv: generated })
    const sessions = [
      makeSession(ddev, booted),
      makeSession(ddev, { ...booted, tier: 'code' }),
      makeSession(ddev, { ...booted, envState: 'stopped' }),
      makeSession(bare, booted),
      makeSession(bare, { ...booted, previewPort: 3000 }),
      makeSession(bare, { ...booted, previewHosts: ['demo.ddev.site'] }),
    ]
    for (const project of [ddev, bare]) {
      const live = sessions.filter(s => s.projectId === project.id && s.envState === 'up' && s.tier === 'preview' && hasPreviewTarget(s, project))
      expect(counts(project.id)?.live).toBe(live.length)
    }
    expect(counts(ddev.id)?.live).toBe(1)
    expect(counts(bare.id)?.live).toBe(2)
  })

  it('counts the open sessions that have a pull request', () => {
    const project = makeProject()
    makeRun(project, [], { prUrl: 'https://example.com/pr/1' })
    makeRun(project, [])
    expect(counts(project.id)).toMatchObject({ open: 2, prs: 1 })
  })

  it('dates the last activity by the newest run or follow-up of any session, however old', () => {
    const project = makeProject()
    const at = (iso: string) => new Date(iso)
    const run = makeRun(project, [], { createdAt: at('2026-01-01T10:00:00Z'), finishedAt: at('2026-01-01T11:00:00Z') })
    makeRun(project, [], { createdAt: at('2026-01-02T10:00:00Z') })
    expect(counts(project.id)?.lastActivityAt).toEqual(at('2026-01-02T10:00:00Z'))
    db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'again', createdAt: at('2026-01-03T10:00:00Z') }).run()
    expect(counts(project.id)?.lastActivityAt).toEqual(at('2026-01-03T10:00:00Z'))
  })
})
