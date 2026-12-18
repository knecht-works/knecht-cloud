import { describe, expect, it, vi } from 'vitest'
import type { Step } from '#shared/utils/workflow'
import { getRun, getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

vi.mock('#server/daemon/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#server/daemon/git')>()
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return { ...actual, prepareSessionCheckout: fakeCheckout }
})
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))

const { startRun } = await import('#server/daemon/runner')
const { webContainerName } = await import('#server/daemon/sandbox')
const { workspaceContainerName } = await import('#server/daemon/workspace')

async function runOnStoppedPreview(step: Step, resetCheckout = false) {
  const project = makeProject()
  const session = makeSession(project, { envState: 'stopped', tier: 'preview' })
  sandbox.stacks.set(session.id, 'stopped')
  const run = makeRun(project, [step], { sessionId: session.id, status: 'queued', resetCheckout })
  await startRun(run.id, project)
  return { sessionId: session.id, run: getRun(run.id) }
}

function inContainers(op: 'container-exec' | 'container-stream') {
  return sandbox.events.flatMap(e => e.op === op ? [{ container: e.container, command: e.command }] : [])
}

describe('shell step and the preview', () => {
  it('discards the previous attempt for Run again in the workspace and leaves the preview stopped', async () => {
    const { sessionId, run } = await runOnStoppedPreview({ type: 'bash', command: 'echo hi' }, true)
    expect(run.status).toBe('success')
    expect(sandbox.stacks.get(sessionId)).toBe('stopped')
    const execs = inContainers('container-exec')
    expect(execs.some(e => e.container === workspaceContainerName(sessionId) && e.command.startsWith('git reset --hard'))).toBe(true)
    expect(execs.every(e => e.container === workspaceContainerName(sessionId))).toBe(true)
    expect(getSessionRow(sessionId).envState).toBe('stopped')
  })

  it('boots the preview first when the step asks for it', async () => {
    const { sessionId, run } = await runOnStoppedPreview({ type: 'bash', command: 'ddev craft up', startPreview: true })
    expect(run.status).toBe('success')
    expect(sandbox.isRunning(sessionId)).toBe(true)
    expect(inContainers('container-stream').map(e => e.container)).toEqual([webContainerName(sessionId)])
    expect(getSessionRow(sessionId).envState).toBe('up')
  })

  it('uses a preview that already runs without starting anything', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'up', tier: 'preview' })
    sandbox.stacks.set(session.id, 'running')
    const run = makeRun(project, [{ type: 'bash', command: 'echo hi' }], { sessionId: session.id, status: 'queued' })
    await startRun(run.id, project)
    expect(getRun(run.id).status).toBe('success')
    expect(workspace.ops(session.id)).not.toContain('up')
    expect(inContainers('container-stream').map(e => e.container)).toEqual([webContainerName(session.id)])
  })
})
