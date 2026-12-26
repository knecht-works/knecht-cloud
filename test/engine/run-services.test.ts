import { expect, it, vi } from 'vitest'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { callRoute } from '../helpers/routes'

vi.mock('#server/daemon/sandbox', async importOriginal => ({
  ...await import('../helpers/fakes/sandbox').then(m => m.module(importOriginal as never)),
  exposedPorts: async () => [{ service: 'web', container: 'web', port: 8025 }],
}))

const services = (await import('#server/api/runs/[id]/services.get')).default

it.each([
  ['a running preview', { envState: 'up', tier: 'preview' }, ['mailpit']],
  ['a code session whose preview boots or was cancelled', { envState: 'up', tier: 'code' }, []],
  ['a stopped preview', { envState: 'stopped', tier: 'preview' }, []],
] as const)('offers the tools of %s', async (_case, env, labels) => {
  const project = makeProject()
  const run = makeRun(project, [], { sessionId: makeSession(project, env).id })
  const res = await callRoute(services, { method: 'GET', route: '/:id', path: `/${run.id}` })
  expect((res.json as { label: string }[]).map(s => s.label)).toEqual(labels)
})
