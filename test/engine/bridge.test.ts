import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { execa } from 'execa'
import { attachTestObject, getRun, makeProject, makeRun, makeSession } from '../helpers/db'
import { remoteWithMain } from '../helpers/git-remote'
import { github } from '../helpers/fakes/github'
import type { GithubIssueSnapshot } from '#server/utils/github-app'

vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
const jiraApi = vi.hoisted(() => ({
  comments: [] as { key: string, body: unknown, parentId?: string | null }[],
  labels: [] as { key: string, add: string[], remove: string[] }[],
  transitions: [] as { key: string, id: string }[],
}))
vi.mock('#server/integrations/jira/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/jira/api')>(),
  addJiraComment: async (key: string, body: unknown, parentId?: string | null) => {
    jiraApi.comments.push({ key, body, parentId })
    return { url: `https://acme.atlassian.net/browse/${key}?focusedCommentId=1` }
  },
  updateJiraLabels: async (key: string, add: string[], remove: string[]) => {
    jiraApi.labels.push({ key, add, remove })
  },
  listJiraLabels: async () => ['backend', 'old'],
  listJiraTransitions: async () => [{ id: '11', to: 'In Progress' }, { id: '21', to: 'In Review' }],
  transitionJiraIssue: async (key: string, id: string) => {
    jiraApi.transitions.push({ key, id })
  },
  getJiraIssueFields: async () => ({ summary: 'Login broken', status: { name: 'To Do' } }),
  getJiraIssueRaw: async (key: string) => ({
    key,
    fields: {
      summary: 'Login broken',
      status: { name: 'To Do' },
      issuetype: { name: 'Bug' },
      attachment: [
        { id: '10', filename: 'login error.png', mimeType: 'image/png', size: 3 },
        { id: '11', filename: 'dump.sql', mimeType: 'application/sql', size: 50 * 1024 * 1024 },
      ],
      parent: { key: 'PROJ-0', fields: { summary: 'Auth epic' } },
      issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'PROJ-7', fields: { summary: 'Session store' } } }],
    },
  }),
  listJiraIssueComments: async () => [{ id: '1', body: { type: 'doc', content: [] } }],
  downloadJiraAttachment: async () => Buffer.from('png'),
}))

vi.mock('#server/integrations/linear/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/linear/api')>(),
  getLinearIssueRaw: async (id: string) => ({
    identifier: id,
    title: 'Footer missing',
    description: 'See ![footer.png](https://uploads.linear.app/a/b/c)',
    url: `https://linear.app/acme/issue/${id}`,
    priorityLabel: 'High',
    state: { name: 'Todo' },
    assignee: null,
    parent: { identifier: 'CRA-1', title: 'Layout' },
    children: { nodes: [{ identifier: 'CRA-3', title: 'Imprint link' }] },
    relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: 'CRA-4', title: 'Launch' } }] },
    inverseRelations: { nodes: [{ type: 'blocks', issue: { identifier: 'CRA-5', title: 'Design' } }] },
    comments: { nodes: [{ body: 'Also [log.txt](https://uploads.linear.app/a/b/d)' }] },
  }),
  downloadLinearUpload: async (url: string) => Buffer.from(url.endsWith('/c') ? 'png' : 'log'),
}))
vi.mock('#server/integrations/plane/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/plane/api')>(),
  planeProjectByIdentifier: async (identifier: string) => ({ id: 'p1', identifier, name: identifier }),
  getPlaneWorkItemByKey: async () => ({ id: 'w2', sequence_id: 2, name: 'Dark mode' }),
  getPlaneWorkItemRaw: async () => ({
    name: 'Dark mode',
    description_html: '<image-component src="11111111-1111-1111-1111-111111111111" status="uploaded"></image-component><p>Make it dark.</p>',
    priority: 'high',
    parent: { id: 'w1' },
    state: { name: 'In Review' },
    assignees: [{ first_name: 'Ann' }],
  }),
  listPlaneComments: async () => [{ id: 'c1', comment_html: '<p>hi</p><image-component src="22222222-2222-2222-2222-222222222222"></image-component>', actor: 'u1' }],
  downloadPlaneAsset: async (id: string) => ({ content: Buffer.from('png'), name: id.startsWith('1') ? 'mockup.png' : 'error.png', type: 'image/png' }),
  listPlaneAttachments: async () => [
    { id: 'a1', attributes: { name: 'mock.png', size: 3, type: 'image/png' }, is_uploaded: true },
    { id: 'a2', attributes: { name: 'half.png', size: 3, type: 'image/png' }, is_uploaded: false },
  ],
  getPlaneRelations: async () => ({ blocked_by: ['w3'], relates_to: ['elsewhere'] }),
  listPlaneLinks: async () => [],
  listPlaneWorkItems: async () => [
    { id: 'w1', sequence_id: 1, name: 'Theming', parent: null },
    { id: 'w2', sequence_id: 2, name: 'Dark mode', parent: 'w1' },
    { id: 'w3', sequence_id: 3, name: 'Tokens', parent: null },
    { id: 'w4', sequence_id: 4, name: 'Toggle', parent: 'w2' },
  ],
  listPlaneMembers: async () => [{ id: 'u1', displayName: 'Ann' }],
  downloadPlaneAttachment: async () => Buffer.from('png'),
}))
// The bridge writes through the session's container; here that is the checkout itself.
vi.mock('#server/daemon/session-sandbox', async () => {
  const { execa } = await import('execa')
  const { sessionCheckoutDir } = await import('#server/utils/storage')
  return {
    sessionSandbox: (sessionId: number) => ({
      exec: async ([cmd, ...args]: string[], opts?: { input?: string | Uint8Array }) => (await execa(cmd!, args, { cwd: sessionCheckoutDir(sessionId), input: opts?.input })).stdout,
    }),
  }
})

const { db, schema } = await import('#server/db')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { readRunLog } = await import('#server/stores/runs')
const { setProjectLink } = await import('#server/stores/project-links')
const handler = (await import('#server/routes/agent-bridge.post')).default
// The dev container sets them, CI does not: replies here carry no session footer either way.
delete process.env.KNECHT_BASE_URL
delete process.env.KNECHT_BASE_DOMAIN

function call(sessionId: number, body: object, token = bridgeToken(sessionId)) {
  return callRoute(handler, { body, headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': token } })
}

function bindObject(sessionId: number, kind: 'issue' | 'pull_request' = 'issue', number = 5) {
  attachTestObject(sessionId, { integration: 'github', kind: kind, key: String(number) })
}

function objectSession(overrides: Parameters<typeof makeRun>[2] = {}) {
  const project = makeProject()
  const run = makeRun(project, [], { status: 'success', ...overrides })
  mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
  bindObject(run.sessionId)
  return { project, run, sessionId: run.sessionId }
}

function ticketSession(integration: 'jira' | 'linear' | 'plane' = 'jira', key = 'PROJ-1') {
  const project = makeProject()
  const run = makeRun(project, [], { status: 'success' })
  mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
  attachTestObject(run.sessionId, { integration: integration, kind: 'issue', key: key })
  return { project, run, sessionId: run.sessionId }
}

describe('agent bridge', () => {
  it('rejects a bad token and an unknown session', async () => {
    const { sessionId } = objectSession()
    expect((await call(sessionId, { op: 'comment', body: 'hi' }, 'nope')).status).toBe(401)
    expect((await call(999_999, { op: 'comment', body: 'hi' })).status).toBe(404)
  })

  it('refuses a session without a checkout', async () => {
    const run = makeRun(makeProject(), [])
    const res = await call(run.sessionId, { op: 'comment', body: 'hi' })
    expect(res.status).toBe(409)
    expect(res.text).toContain('no checkout')
  })

  it('refuses to open a PR from the session base branch', async () => {
    const project = makeProject()
    const session = makeSession(project, { branch: 'develop', baseBranch: 'develop' })
    const run = makeRun(project, [], { status: 'success', sessionId: session.id })
    const dir = sessionCheckoutDir(run.sessionId)
    mkdirSync(dir, { recursive: true })
    await execa('git', ['init', '-q', '-b', 'develop'], { cwd: dir })
    await execa('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
    const res = await call(run.sessionId, { op: 'open-pr', title: 'Fix' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('refusing to open a PR from the base branch \'develop\'')
  })

  it('refuses to open a PR from the default branch when the session base is another branch', async () => {
    const project = makeProject()
    const session = makeSession(project, { branch: 'main', baseBranch: 'release' })
    const run = makeRun(project, [], { status: 'success', sessionId: session.id })
    const dir = sessionCheckoutDir(run.sessionId)
    mkdirSync(dir, { recursive: true })
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir })
    await execa('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
    const res = await call(run.sessionId, { op: 'open-pr', title: 'Fix' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('refusing to open a PR from the base branch \'main\'')
  })

  it('rejects an unknown op', async () => {
    const { sessionId } = objectSession()
    const res = await call(sessionId, { op: 'assign', to: 'me' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('invalid request')
  })

  it('refuses a status change where the integration has no statuses', async () => {
    const { sessionId } = objectSession()
    const res = await call(sessionId, { op: 'status', status: 'Done' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('not supported for issue #5')
  })

  it('refuses to comment on a session that has no object', async () => {
    const run = makeRun(makeProject(), [])
    mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
    const res = await call(run.sessionId, { op: 'comment', body: 'hi' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('does not belong to a ticket, issue or pull request')
  })

  it('acts on another object of the session by key and refuses one outside it', async () => {
    const project = makeProject()
    const session = makeRun(project, [], { status: 'success' }).sessionId
    mkdirSync(join(sessionCheckoutDir(session), '.git'), { recursive: true })
    attachTestObject(session, { integration: 'jira', kind: 'issue', key: 'PROJ-1' })
    const pr = attachTestObject(session, { integration: 'github', kind: 'pull_request', key: '42' })
    makeRun(project, [], { sessionId: session, status: 'running', objectId: pr.id, actor: { id: 'gh-1', name: 'octo' } })

    const res = await call(session, { op: 'comment', body: 'Reviewed, see PR #42.', on: 'proj-1' })
    expect(res.text).toContain('on ticket PROJ-1')
    expect(jiraApi.comments.at(-1)).toMatchObject({ key: 'PROJ-1' })
    expect(JSON.stringify(jiraApi.comments.at(-1)!.body)).not.toContain('mention')

    expect((await call(session, { op: 'status', status: 'In Review', on: 'PROJ-1' })).text).toContain('on ticket PROJ-1')
    github.labels = ['bug', 'help wanted']
    expect((await call(session, { op: 'label', add: ['bug'], on: '#42' })).text).toContain('on pull request #42')

    const foreign = await call(session, { op: 'comment', body: 'hi', on: 'OTHER-9' })
    expect(foreign.status).toBe(400)
    expect(foreign.text).toContain('OTHER-9 is not part of this session. Its objects: PROJ-1, 42')
  })

  it('makes a dashboard follow-up name the object it posts on once the session holds several', async () => {
    const project = makeProject()
    const run = makeRun(project, [], { status: 'success' })
    mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
    attachTestObject(run.sessionId, { integration: 'github', kind: 'issue', key: '5' })
    const pr = attachTestObject(run.sessionId, { integration: 'github', kind: 'pull_request', key: '42' })
    db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'say it is ready', origin: 'dashboard', status: 'running', objectId: pr.id }).run()

    for (const op of [{ op: 'comment', body: 'Ready for review.' }, { op: 'label', add: ['bug'] }]) {
      const res = await call(run.sessionId, op)
      expect(res.status).toBe(400)
      expect(res.text).toContain('pass --on <KEY> with one of: 5, 42')
    }
    expect((await call(run.sessionId, { op: 'comment', body: 'Ready for review.', on: '5' })).text).toContain('on issue #5')
  })

  it('refuses a reply with a link that only works inside the sandbox, and posts nothing', async () => {
    const { sessionId } = objectSession()
    const res = await call(sessionId, { op: 'comment', body: 'Check http://localhost/team' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('http://localhost/team: only works inside the sandbox')
    expect(github.comments).toHaveLength(0)
  })

  it('refuses replies while a workflow with replies disabled is running', async () => {
    const wf = db.insert(schema.workflows).values({ name: 'silent', steps: [], repliesEnabled: false }).returning().get()
    const { sessionId } = objectSession({ status: 'running', workflowId: wf.id })
    const res = await call(sessionId, { op: 'comment', body: 'hi' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('disabled for this workflow')
  })

  it('works for the workflow run while a mention of the session waits for its queued turn', async () => {
    const { project, run: mention, sessionId } = objectSession({ status: 'running', kind: 'mention' })
    const ticket = attachTestObject(sessionId, { integration: 'jira', kind: 'issue', key: 'PROJ-8' })
    db.insert(schema.followups).values({ sessionId, runId: mention.id, prompt: 'go on', origin: 'agent', status: 'queued', replyTo: { thread: null, person: { id: 'gh-1', name: 'octo' } } }).run()
    const workflow = db.insert(schema.workflows).values({ name: 'loud', steps: [] }).returning().get()
    const run = makeRun(project, [], { sessionId, status: 'running', workflowId: workflow.id, objectId: ticket.id, actor: { id: 'user-2', name: 'Ann' } })
    const origin = remoteWithMain().replace('file://', '')
    rmSync(sessionCheckoutDir(sessionId), { recursive: true })
    execFileSync('git', ['clone', '-q', '-b', 'pushed', origin, sessionCheckoutDir(sessionId)])
    github.openPullRequest = { url: 'https://github.com/acme/app/pull/9', number: 9 }

    expect((await call(sessionId, { op: 'open-pr', title: 'Fix' })).text).toContain('opened PR #9')
    expect([getRun(run.id), getRun(mention.id)]).toMatchObject([
      { branch: 'pushed', prUrl: 'https://github.com/acme/app/pull/9' },
      { branch: null, prUrl: null },
    ])
    expect(readRunLog(run.id, 0).text).toContain('opened PR #9')
    expect(readRunLog(mention.id, 0).text).toBe('')

    expect((await call(sessionId, { op: 'comment', body: 'Done' })).status).toBe(200)
    expect(jiraApi.comments.at(-1)!.key).toBe('PROJ-8')
    expect(JSON.stringify(jiraApi.comments.at(-1)!.body)).toContain('"id":"user-2"')

    db.update(schema.workflows).set({ repliesEnabled: false }).where(eq(schema.workflows.id, workflow.id)).run()
    expect((await call(sessionId, { op: 'comment', body: 'Again' })).text).toContain('disabled for this workflow')
  })

  it('logs what a chat turn does in the run the turn belongs to', async () => {
    const { project, run, sessionId } = objectSession()
    const newer = makeRun(project, [], { sessionId, status: 'success' })
    db.insert(schema.followups).values({ sessionId, runId: run.id, prompt: 'x', status: 'running' }).run()
    await call(sessionId, { op: 'credential' })
    expect(readRunLog(run.id, 0).text).toContain('issued a repo credential')
    expect(readRunLog(newer.id, 0).text).toBe('')
  })

  it('hands the agent the current state of the object', async () => {
    const { sessionId } = objectSession()
    github.issues.set(5, {
      issue: {
        number: 5,
        title: 'Broken build',
        html_url: 'https://github.com/acme/app/issues/5',
        state: 'open',
        user: { login: 'ann' },
        labels: [{ name: 'bug' }],
        assignees: [],
        body: 'It fails.\n\n<img src="https://github.com/user-attachments/assets/aaaaaaaa-1111-2222-3333-444444444444" />',
        body_html: '<p>It fails.</p><img src="https://private-user-images.githubusercontent.com/1/9-aaaaaaaa-1111-2222-3333-444444444444.png?jwt=x&amp;y=1">',
      },
      comments: [{ user: { login: 'bob' }, created_at: '2026-11-06T10:00:00Z', body: 'Log attached', body_html: '<a href="https://github.com/user-attachments/files/77/build.log">build.log</a>' }],
      pull: null,
      reviews: [],
      reviewComments: [],
      parent: null,
      subIssues: [{ number: 8, title: 'Pin node' }],
    } as unknown as GithubIssueSnapshot)
    github.uploads.set('https://private-user-images.githubusercontent.com/1/9-aaaaaaaa-1111-2222-3333-444444444444.png?jwt=x&y=1', Buffer.from('png'))
    const res = await call(sessionId, { op: 'context' })
    expect(res.status).toBe(200)
    expect(res.text).toContain('# Issue #5: Broken build\nhttps://github.com/acme/app/issues/5\nopen · by ann · labels bug\n')
    expect(res.text).toContain('- .knecht/objects/5/attachments/aaaaaaaa-1111-2222-3333-444444444444.png (image/png, 1 KB)')
    expect(res.text).toContain('- build.log not downloaded: GitHub serves a file uploaded to a private repository only to a signed-in browser')
    expect(res.text).toContain('- #8 (sub-issue): Pin node')
    expect(res.text).toContain('### bob · 2026-11-06T10:00:00Z\n\nLog attached')
    expect(readFileSync(join(sessionCheckoutDir(sessionId), '.knecht', 'objects', '5', 'attachments', 'aaaaaaaa-1111-2222-3333-444444444444.png'), 'utf8')).toBe('png')

    const bare = makeRun(makeProject(), [])
    mkdirSync(join(sessionCheckoutDir(bare.sessionId), '.git'), { recursive: true })
    expect((await call(bare.sessionId, { op: 'context' })).status).toBe(400)
  })
})

describe('agent bridge preview', () => {
  function codeSession() {
    const project = makeProject()
    const run = makeRun(project, [], { status: 'success' })
    mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
    return { project, run, sessionId: run.sessionId }
  }
  const runningTurn = (sessionId: number, runId: number, values: Partial<typeof schema.followups.$inferInsert> = {}) =>
    db.insert(schema.followups).values({ sessionId, runId, prompt: 'fix it', status: 'running', ...values }).returning().get()
  const queuedTurns = (sessionId: number) => db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).all().filter(f => f.status === 'queued')

  it('queues an agent follow-up that carries the turn it continues', async () => {
    const { run, sessionId } = codeSession()
    const object = attachTestObject(sessionId, { integration: 'github', kind: 'issue', key: '5' })
    const replyTo = { thread: 't1', person: { id: 'gh-1', name: 'ann' } }
    runningTurn(sessionId, run.id, { origin: 'mention', objectId: object.id, replyTo, requestedBy: 'ann', model: 'anthropic/claude-opus-5-5' })

    const res = await call(sessionId, { op: 'preview', task: ' check the footer ' })
    expect(res.status).toBe(200)
    expect(res.text).toContain('queued a preview boot')
    expect(queuedTurns(sessionId)).toMatchObject([{ origin: 'agent', previewAction: 'start', runId: run.id, prompt: expect.stringContaining('check the footer'), objectId: object.id, replyTo, requestedBy: 'ann', model: 'anthropic/claude-opus-5-5' }])
    expect(db.select().from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all()).toHaveLength(1)
  })

  it('queues again from the turn after a boot, so the agent can retry', async () => {
    const { run, sessionId } = codeSession()
    runningTurn(sessionId, run.id, { origin: 'agent', previewAction: 'start' })
    const res = await call(sessionId, { op: 'preview', action: 'start', task: 'try again' })
    expect(res.status).toBe(200)
    expect(queuedTurns(sessionId)).toMatchObject([{ origin: 'agent', previewAction: 'start', prompt: expect.stringContaining('try again') }])
  })

  it('starts a stopped preview again', async () => {
    const { run, sessionId } = codeSession()
    db.update(schema.sessions).set({ tier: 'preview', envState: 'stopped' }).where(eq(schema.sessions.id, sessionId)).run()
    runningTurn(sessionId, run.id, { origin: 'agent', previewAction: 'restart' })
    expect((await call(sessionId, { op: 'preview', action: 'start' })).status).toBe(200)
    expect(queuedTurns(sessionId)).toMatchObject([{ origin: 'agent', previewAction: 'start' }])
  })

  it('restarts or rebuilds a session that has a preview', async () => {
    for (const action of ['restart', 'rebuild'] as const) {
      const { run, sessionId } = codeSession()
      db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, sessionId)).run()
      runningTurn(sessionId, run.id, { origin: 'agent', previewAction: 'start' })
      const res = await call(sessionId, { op: 'preview', action })
      expect(res.status).toBe(200)
      expect(res.text).toContain(`queued a preview ${action}`)
      expect(queuedTurns(sessionId)).toMatchObject([{ origin: 'agent', previewAction: action }])
    }
  })

  it('refuses outside a follow-up, a second request in one turn and an action the tier does not allow', async () => {
    const workflow = codeSession()
    const inRun = await call(workflow.sessionId, { op: 'preview' })
    expect(inRun.status).toBe(400)
    expect(inRun.text).toContain('works in follow-ups and mentions')

    const twice = codeSession()
    runningTurn(twice.sessionId, twice.run.id)
    expect((await call(twice.sessionId, { op: 'preview' })).status).toBe(200)
    const second = await call(twice.sessionId, { op: 'preview', action: 'start' })
    expect(second.status).toBe(400)
    expect(second.text).toContain('finish your turn now')

    const code = codeSession()
    runningTurn(code.sessionId, code.run.id)
    const restart = await call(code.sessionId, { op: 'preview', action: 'restart' })
    expect(restart.status).toBe(400)
    expect(restart.text).toContain('no preview yet')

    const running = codeSession()
    db.update(schema.sessions).set({ tier: 'preview', envState: 'up' }).where(eq(schema.sessions.id, running.sessionId)).run()
    runningTurn(running.sessionId, running.run.id)
    expect((await call(running.sessionId, { op: 'preview', action: 'start' })).text).toContain('already running')
    expect([workflow, code, running].flatMap(s => queuedTurns(s.sessionId))).toHaveLength(0)
    expect(queuedTurns(twice.sessionId)).toHaveLength(1)
  })
})

describe('agent bridge on a Jira ticket', () => {
  it('loads a ticket of a linked project by key and refuses any other', async () => {
    const { project, sessionId } = ticketSession()
    setProjectLink(project.id, 'jira', 'PROJ')
    const linked = await call(sessionId, { op: 'context', key: 'PROJ-7' })
    expect(linked.status).toBe(200)
    expect(linked.text).toContain('.knecht/objects/PROJ-7/ticket.json')

    const foreign = await call(sessionId, { op: 'context', key: 'OTHER-1' })
    expect(foreign.status).toBe(400)
    expect(foreign.text).toContain('OTHER-1 is not in a Jira project linked to this Knecht project')
  })

  it('answers a mention in its thread and addresses whoever asked', async () => {
    const { run, sessionId } = ticketSession()
    db.insert(schema.followups).values({
      sessionId,
      runId: run.id,
      prompt: '@Knecht fix it',
      origin: 'mention',
      status: 'running',
      replyTo: { thread: '10398', person: { id: 'user-1', name: 'Ann Example' } },
    }).run()
    await call(sessionId, { op: 'comment', body: 'Fixed.' })
    expect(jiraApi.comments.at(-1)).toMatchObject({
      parentId: '10398',
      body: { content: [{ type: 'paragraph', content: [
        { type: 'mention', attrs: { id: 'user-1', text: '@Ann Example' } },
        { type: 'text', text: ' ' },
        { type: 'text', text: 'Fixed.' },
      ] }] },
    })

    await call(sessionId, { op: 'comment', body: 'PR is up.', newThread: true })
    expect(jiraApi.comments.at(-1)).toMatchObject({
      parentId: null,
      body: { content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'user-1' } }, { type: 'text', text: ' ' }, { type: 'text', text: 'PR is up.' }] }] },
    })
  })
})

describe('agent bridge on a Linear issue', () => {
  it('loads an issue of a linked team by key and refuses any other', async () => {
    const { project, sessionId } = ticketSession('linear', 'CRA-2')
    setProjectLink(project.id, 'linear', 'CRA')
    expect((await call(sessionId, { op: 'context', key: 'CRA-4' })).text).toContain('# CRA-4: ')
    expect((await call(sessionId, { op: 'context', key: 'ENG-1' })).status).toBe(400)
  })
})

describe('agent bridge on a Plane work item', () => {
  it('loads a work item of a linked project by key and refuses any other', async () => {
    const { project, sessionId } = ticketSession('plane', 'CRAFT-2')
    setProjectLink(project.id, 'plane', 'CRAFT')
    expect((await call(sessionId, { op: 'context', key: 'CRAFT-3' })).status).toBe(200)
    expect((await call(sessionId, { op: 'context', key: 'OTHER-1' })).status).toBe(400)
  })
})
