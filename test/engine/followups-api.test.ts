import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun } from '../helpers/db'
import { asMember } from '../helpers/login'
import { dispatcher } from '../helpers/fakes/dispatcher'
import type { LiveEvent } from '#server/utils/live'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
const titled: { runId: number, prompt: string }[] = []
vi.mock('#server/daemon/run-title', () => ({
  titleRun: async (runId: number, prompt: string) => {
    titled.push({ runId, prompt })
  },
}))
let duringUserLookup: (() => void) | null = null
vi.mock('#server/utils/member-session', async (original) => {
  const real = await original<typeof import('#server/utils/member-session')>()
  return {
    ...real,
    requireMember: async (event: Parameters<typeof real.requireMember>[0]) => {
      const member = await real.requireMember(event)
      duringUserLookup?.()
      duringUserLookup = null
      return member
    },
  }
})

const { db, schema } = await import('#server/db')
const { onLive } = await import('#server/utils/live')
const handler = await asMember('samuelreichor', (await import('#server/api/sessions/[id]/followups.post')).default)
const deleteHandler = (await import('#server/api/followups/[id].delete')).default
const attachmentHandler = (await import('#server/api/followups/[id]/attachments/[name].get')).default
const retryHandler = (await import('#server/api/followups/[id]/retry.post')).default

function post(sessionId: number, body: Record<string, unknown> = { prompt: 'more' }) {
  return callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${sessionId}/followups`, body })
}

function liveRun(status: 'success' | 'failed' | 'running' | 'queued' | 'cancelled', envState: 'up' | 'stopped' | 'down' = 'up') {
  const run = makeRun(makeProject(), [], { status })
  db.update(schema.sessions).set({ envState }).where(eq(schema.sessions.id, run.sessionId)).run()
  return run
}

const runsOf = (sessionId: number) => db.select().from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all()

describe('POST /api/sessions/:id/followups', () => {
  it.each([
    ['up', 1],
    ['stopped', 1],
    ['down', 2],
  ] as const)('needs a run to start the environment only when that is gone: %s', async (envState, runs) => {
    const { sessionId } = liveRun('success', envState)
    expect((await post(sessionId)).status).toBe(200)
    expect((await post(sessionId, { prompt: 'and this' })).status).toBe(200)
    expect(runsOf(sessionId)).toHaveLength(runs)
  })

  it('starts nothing for /clear', async () => {
    const { sessionId } = liveRun('success', 'down')
    expect((await post(sessionId, { prompt: '/clear' })).status).toBe(200)
    expect(runsOf(sessionId)).toHaveLength(1)
  })

  it('accepts a follow-up on a cancelled mention run: the conversation goes on', async () => {
    const run = liveRun('cancelled')
    db.update(schema.runs).set({ kind: 'mention' }).where(eq(schema.runs.id, run.id)).run()
    expect((await post(run.sessionId)).status).toBe(200)
  })
})

describe('a session that changes while a message is on its way', () => {
  const turnsOf = (sessionId: number) => db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).all()
  const loseEnvironment = (run: { id: number, sessionId: number }) => {
    db.update(schema.runs).set({ status: 'cancelled' }).where(eq(schema.runs.id, run.id)).run()
    db.update(schema.sessions).set({ envState: 'down' }).where(eq(schema.sessions.id, run.sessionId)).run()
  }

  it('starts the environment when it goes while the sender is looked up', async () => {
    const run = liveRun('running')
    duringUserLookup = () => loseEnvironment(run)
    expect((await post(run.sessionId)).status).toBe(200)
    expect(turnsOf(run.sessionId)).toMatchObject([{ status: 'queued' }])
    expect(runsOf(run.sessionId).at(-1)).toMatchObject({ status: 'queued' })
  })

  it('starts the environment when it goes while the files are written', async () => {
    const run = liveRun('running')
    const form = new FormData()
    form.append('prompt', 'look at these')
    for (let i = 0; i < 10; i++) form.append('files', new File([new Uint8Array(5 * 1024 * 1024)], `shot-${i}.png`, { type: 'image/png' }))
    const files = join(process.env.KNECHT_DATA_DIR!, 'attachments')
    mkdirSync(files, { recursive: true })
    const uploading = () => readdirSync(files).some(name => name.startsWith('upload-'))
    const sending = callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, form })
    while (!uploading()) await new Promise(resolve => setImmediate(resolve))
    loseEnvironment(run)
    expect((await sending).status).toBe(200)
    expect(turnsOf(run.sessionId)).toMatchObject([{ status: 'queued' }])
    expect(runsOf(run.sessionId).at(-1)).toMatchObject({ status: 'queued' })
    expect(uploading()).toBe(false)
  })

  it('does not clear the conversation under a turn that starts while the sender is looked up', async () => {
    const run = liveRun('success')
    db.update(schema.sessions).set({ agentSessionId: 'ses_old' }).where(eq(schema.sessions.id, run.sessionId)).run()
    duringUserLookup = () => {
      db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'x', status: 'running' }).run()
    }
    expect((await post(run.sessionId, { prompt: '/clear' })).status).toBe(409)
    expect(db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()!.agentSessionId).toBe('ses_old')
  })
})

describe('session title', () => {
  it('comes from the first message only when no workflow started the session, also after a preview start', async () => {
    const boot = (run: { projectId: number, sessionId: number }) => db.insert(schema.runs)
      .values({ projectId: run.projectId, sessionId: run.sessionId, workflow: 'Boot preview', workflowId: null, status: 'success', steps: [{ type: 'ddev-start', id: 'boot' }] }).run()
    const byHand = liveRun('success')
    const byWorkflow = liveRun('success')
    const { id: workflowId } = db.insert(schema.workflows).values({ name: 'Implement', steps: [] }).returning().get()
    db.update(schema.runs).set({ workflowId }).where(eq(schema.runs.id, byWorkflow.id)).run()
    for (const run of [byHand, byWorkflow]) {
      boot(run)
      await post(run.sessionId, { prompt: 'Fix the footer' })
    }
    expect(titled.filter(t => t.prompt === 'Fix the footer').map(t => t.runId)).toEqual([byHand.id])
  })

  it('keeps a title the run already has and never names a run from /pr', async () => {
    const named = liveRun('success')
    db.update(schema.runs).set({ title: 'Fix the footer' }).where(eq(schema.runs.id, named.id)).run()
    await post(named.sessionId, { prompt: 'and the header' })
    const published = liveRun('success')
    await post(published.sessionId, { prompt: '/pr' })
    expect(titled.map(t => t.runId)).not.toContain(named.id)
    expect(titled.map(t => t.runId)).not.toContain(published.id)
  })
})

describe('chat commands and options', () => {
  it('/clear finishes on the spot with a divider and makes the next turn start a fresh agent session', async () => {
    const run = liveRun('success')
    db.update(schema.sessions).set({ agentSessionId: 'ses_old', agentHandover: 'old summary' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const res = await post(run.sessionId, { prompt: '/clear' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ prompt: '/clear', status: 'success' })
    expect(dispatcher.startedNow).not.toContain((res.json as { id: number }).id)
    const items = db.select().from(schema.agentItems).where(eq(schema.agentItems.followupId, (res.json as { id: number }).id)).all()
    expect(items.map(i => i.type)).toEqual(['divider'])
    expect(db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()).toMatchObject({ agentSessionId: null, agentHandover: null })
  })

  it('announces new turns on the session stream and lets a queued one be removed again', async () => {
    const run = liveRun('running')
    const events: LiveEvent[] = []
    const off = onLive(run.sessionId, e => events.push(e))
    const res = await post(run.sessionId)
    const id = (res.json as { id: number }).id
    expect(events).toEqual([{ type: 'followup', sessionId: run.sessionId, followup: expect.objectContaining({ id, status: 'queued' }) }])

    const removed = await callRoute(deleteHandler, { method: 'DELETE', route: '/followups/:id', path: `/followups/${id}` })
    expect(removed.status).toBe(200)
    expect(events.at(-1)).toEqual({ type: 'followup-removed', sessionId: run.sessionId, id })
    expect(db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()).toBeUndefined()
    off()

    db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, run.id)).run()
    const running = (await post(run.sessionId)).json as { id: number }
    db.update(schema.followups).set({ status: 'running' }).where(eq(schema.followups.id, running.id)).run()
    expect((await callRoute(deleteHandler, { method: 'DELETE', route: '/followups/:id', path: `/followups/${running.id}` })).status).toBe(409)
  })

  it('stores multipart attachments next to the turn and serves them back', async () => {
    const run = liveRun('success')
    const form = new FormData()
    form.set('prompt', 'look at this')
    form.append('files', new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    form.append('files', new File(['again'], 'notes.txt', { type: 'text/plain' }))
    const res = await callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, form })
    expect(res.status).toBe(200)
    const created = res.json as { id: number, attachments: { name: string, size: number, type: string }[] }
    expect(created.attachments).toEqual([
      { name: 'notes.txt', size: 5, type: 'text/plain' },
      { name: 'notes-2.txt', size: 5, type: 'text/plain' },
    ])
    const served = await callRoute(attachmentHandler, { method: 'GET', route: '/followups/:id/attachments/:name', path: `/followups/${created.id}/attachments/notes-2.txt` })
    expect(served.status).toBe(200)
    expect(served.text).toBe('again')
    expect((await callRoute(attachmentHandler, { method: 'GET', route: '/followups/:id/attachments/:name', path: `/followups/${created.id}/attachments/other.txt` })).status).toBe(404)
  })

  it('shows a message to the queue only with its files on disk, and starts it behind one sent meanwhile', async () => {
    const run = liveRun('success')
    const form = new FormData()
    form.append('prompt', 'look at these')
    for (let i = 0; i < 10; i++) form.append('files', new File([new Uint8Array(5 * 1024 * 1024)], `shot-${i}.png`, { type: 'image/png' }))
    const files = join(process.env.KNECHT_DATA_DIR!, 'attachments')
    mkdirSync(files, { recursive: true })
    const existing = readdirSync(files).length
    let sent = false
    const sending = callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, form }).finally(() => {
      sent = true
    })
    const incomplete: unknown[] = []
    let meanwhile: ReturnType<typeof post> | undefined
    while (!sent) {
      const queued = db.select().from(schema.followups).where(eq(schema.followups.sessionId, run.sessionId)).all()
      incomplete.push(...queued.filter(f => f.prompt === 'look at these' && (f.attachments.length < 10 || !f.attachments.every(a => existsSync(join(files, String(f.id), a.name))))))
      if (!meanwhile && readdirSync(files).length > existing) meanwhile = post(run.sessionId, { prompt: 'and this' })
      await new Promise(resolve => setImmediate(resolve))
    }
    const { id } = (await sending).json as { id: number }
    const other = (await meanwhile!).json as { id: number }

    expect(incomplete).toEqual([])
    expect(dispatcher.startedNow.filter(f => f === id || f === other.id)).toHaveLength(1)
    expect(readdirSync(files).filter(name => name.startsWith('upload-'))).toEqual([])
  })

  it('refuses more than 10 files and requests over 100 MB in total', async () => {
    const run = liveRun('success')
    const send = (files: File[]) => {
      const form = new FormData()
      form.set('prompt', 'look at this')
      for (const file of files) form.append('files', file)
      return callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, form })
    }
    const sized = (mb: number, name = 'big.bin') => new File([new Uint8Array(Math.round(mb * 1024 * 1024))], name)

    expect((await send(Array.from({ length: 11 }, (_, i) => new File(['x'], `${i}.txt`)))).status).toBe(400)
    expect((await send(Array.from({ length: 10 }, (_, i) => new File(['x'], `${i}.txt`)))).status).toBe(200)
    expect((await send([sized(100.5)])).status).toBe(413)
    expect((await send([sized(51, 'a.bin'), sized(51, 'b.bin')])).status).toBe(413)
    expect((await send([sized(25, 'a.bin'), sized(25, 'b.bin')])).status).toBe(200)
    expect(db.select().from(schema.followups).where(eq(schema.followups.runId, run.id)).all()).toHaveLength(2)
  })

  it('serves only images with their own type, everything else as a download', async () => {
    const run = liveRun('success')
    const form = new FormData()
    form.set('prompt', 'look at this')
    form.append('files', new File(['<script>alert(1)</script>'], 'page.html', { type: 'text/html' }))
    form.append('files', new File(['png'], 'shot.png', { type: 'image/png' }))
    const created = (await callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, form })).json as { id: number }
    const get = (name: string) => callRoute(attachmentHandler, { method: 'GET', route: '/followups/:id/attachments/:name', path: `/followups/${created.id}/attachments/${name}` })

    const html = await get('page.html')
    expect(html.headers.get('content-type')).toBe('application/octet-stream')
    expect(html.headers.get('content-disposition')).toBe('attachment; filename="page.html"')
    expect(html.headers.get('x-content-type-options')).toBe('nosniff')
    const png = await get('shot.png')
    expect(png.headers.get('content-type')).toBe('image/png')
    expect(png.headers.get('content-disposition')).toBeNull()
  })

  it('serves an SVG as a download however its type is spelled', async () => {
    const run = liveRun('success')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'
    const part = (name: string, type: string) => `--b\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${svg}\r\n`
    const body = `--b\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nlook\r\n${part('a.svg', 'image/SVG+xml')}${part('b.svg', 'image/svg+xml,image/png')}${part('c.svg', 'IMAGE/PNG;x=svg')}${part('d.html', 'image/png,text/html')}--b--\r\n`
    const created = (await callRoute(handler, { route: '/sessions/:id/followups', path: `/sessions/${run.sessionId}/followups`, body, headers: { 'content-type': 'multipart/form-data; boundary=b' } })).json as { id: number }
    const get = (name: string) => callRoute(attachmentHandler, { method: 'GET', route: '/followups/:id/attachments/:name', path: `/followups/${created.id}/attachments/${name}` })

    for (const name of ['a.svg', 'b.svg']) {
      const res = await get(name)
      expect(res.headers.get('content-type')).toBe('application/octet-stream')
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${name}"`)
    }
    expect((await get('c.svg')).headers.get('content-type')).toBe('image/png')
    expect((await get('d.html')).headers.get('content-type')).toBe('image/png')
  })

  it('retries a failed turn in place: transcript cleared, row queued again, stream told', async () => {
    const run = liveRun('success')
    const failed = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'again', model: 'claude-opus-4-6', status: 'failed', error: 'boom', finishedAt: new Date() }).returning().get()
    db.insert(schema.agentItems).values({ sessionId: run.sessionId, followupId: failed.id, seq: 0, type: 'message', text: 'half an answer' }).run()
    const events: LiveEvent[] = []
    const off = onLive(run.sessionId, e => events.push(e))
    const res = await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${failed.id}/retry` })
    off()
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ id: failed.id, status: 'queued', error: null, model: 'claude-opus-4-6' })
    expect(db.select().from(schema.agentItems).where(eq(schema.agentItems.followupId, failed.id)).all()).toHaveLength(0)
    expect(events).toEqual([{ type: 'followup-reset', sessionId: run.sessionId, followup: expect.objectContaining({ id: failed.id, status: 'queued' }) }])
    expect(dispatcher.startedNow).toContain(failed.id)

    const running = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'x', status: 'running' }).returning().get()
    expect((await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${running.id}/retry` })).status).toBe(409)
  })

  it.each([
    ['a stopped mention turn', { kind: 'mention' as const }],
    ['a turn on a cancelled run that only booted the preview', { steps: [{ type: 'ddev-start' as const, id: 'boot-preview' }] }],
  ])('retries %s, like a new message would be accepted', async (_case, cancelled) => {
    const run = liveRun('cancelled')
    db.update(schema.runs).set(cancelled).where(eq(schema.runs.id, run.id)).run()
    const stopped = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'x', status: 'failed', error: 'Cancelled' }).returning().get()
    expect((await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${stopped.id}/retry` })).status).toBe(200)
  })

  it('leaves a failed workflow step to the run\'s own retry', async () => {
    const run = liveRun('failed')
    const step = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'x', origin: 'workflow', status: 'failed', error: 'boom' }).returning().get()
    expect((await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${step.id}/retry` })).status).toBe(409)
    expect(dispatcher.startedNow).not.toContain(step.id)
  })

  it('queues a steered custom /command instead of sending it as plain text, while plain messages steer live', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    const { registerSteerTarget } = await import('#server/daemon/opencode-server')
    const steered: { text: string, by: string | null | undefined }[] = []
    replaceAgentConfig([
      ['commands/review.md', Buffer.from('---\ndescription: Review\n---\nReview $ARGUMENTS\n')],
    ])
    const run = liveRun('running')
    const unregister = registerSteerTarget(run.sessionId, {
      model: 'claude-sonnet-4-5',
      defaultModel: 'claude-sonnet-4-5',
      steer: async (text, by) => {
        steered.push({ text, by })
      },
    })
    try {
      const cmd = await post(run.sessionId, { prompt: '/review src/auth.ts', mode: 'steer', model: 'claude-opus-4-6' })
      expect(cmd.status).toBe(200)
      expect(cmd.json).toMatchObject({ status: 'queued', prompt: '/review src/auth.ts', model: 'claude-opus-4-6' })
      expect(steered).toEqual([])

      // Switching the model queues the message so the new model actually runs instead of being ignored.
      const switched = await post(run.sessionId, { prompt: 'try with opus', mode: 'steer', model: 'claude-opus-4-6' })
      expect(switched.status).toBe(200)
      expect(switched.json).toMatchObject({ status: 'queued', prompt: 'try with opus', model: 'claude-opus-4-6' })
      expect(steered).toEqual([])

      const plain = await post(run.sessionId, { prompt: 'focus on tests', mode: 'steer' })
      expect(plain.status).toBe(200)
      expect(plain.json).toEqual({ steered: true })
      expect(steered).toEqual([{ text: 'focus on tests', by: 'samuelreichor' }])
    }
    finally {
      unregister()
      replaceAgentConfig([])
    }
  })
})
