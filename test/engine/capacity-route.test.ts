import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun } from '../helpers/db'

const { db, schema } = await import('#server/db')
const { updateSettings } = await import('#server/utils/settings')
const route = (await import('#server/api/capacity.get')).default

describe('GET /api/capacity', () => {
  it('counts running previews and runs against their limits', async () => {
    const project = makeProject()
    for (const tier of ['preview', 'preview', 'code'] as const) {
      const run = makeRun(project, [])
      db.update(schema.sessions).set({ envState: 'up', tier }).where(eq(schema.sessions.id, run.sessionId)).run()
    }
    updateSettings({ maxConcurrentRuns: 2, maxRunningPreviews: 3 })
    try {
      const res = await callRoute(route, { method: 'GET' })
      expect(res.json).toMatchObject({ previews: { running: 2, limit: 3 }, runs: { running: 0, limit: 2 } })
    }
    finally {
      updateSettings({ maxConcurrentRuns: null, maxRunningPreviews: null })
    }
  })
})
