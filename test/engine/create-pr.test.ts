import { describe, expect, it, vi } from 'vitest'
import type { ActionRuntime } from '#server/workflows/actions'
import { makeProject, makeRun } from '../helpers/db'

vi.mock('#server/daemon/git', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/git')>(),
  pushBranch: async () => {},
}))
const git = vi.hoisted(() => ({
  credentials: async () => ({ cloneUrl: 'https://x', username: 'x', token: 't' }),
  createPullRequest: vi.fn(),
  updatePullRequest: vi.fn(async () => {}),
  commentOnPullRequest: vi.fn(async () => ({ url: 'https://x/pull/7#issuecomment-1' })),
}))
vi.mock('#server/git', () => ({ gitProvider: () => git }))
vi.mock('#server/utils/sessions', async importOriginal => ({
  ...await importOriginal<typeof import('#server/utils/sessions')>(),
  withSessionFooter: (body: string) => body,
}))

const { createPrAction } = await import('#server/workflows/actions/create-pr')
const { commentPrAction } = await import('#server/workflows/actions/comment-pr')

function runtime() {
  const project = makeProject()
  const run = makeRun(project, [])
  const rt = {
    runId: run.id,
    sessionId: run.sessionId,
    project,
    ctx: { branch: { name: 'knecht/security-1' } },
    log: () => {},
    sandbox: { ensureUp: async () => {} },
  } as unknown as ActionRuntime
  return { project, rt }
}

async function createPr(existingBody: string | null) {
  const { project, rt } = runtime()
  git.createPullRequest.mockImplementation(async (_repo, params: { body: string }) =>
    ({ url: 'https://x/pull/7', number: 7, existing: existingBody !== null, body: existingBody ?? params.body }))
  git.updatePullRequest.mockClear()
  const outputs = await createPrAction.run({ type: 'create-pr', id: 'pr', title: 'Security updates', body: 'Second run' }, rt)
  return { project, rt, outputs, created: git.createPullRequest.mock.lastCall![1].body as string }
}

describe('create-pr', () => {
  it('marks its part of a new description', async () => {
    const { created, outputs } = await createPr(null)
    expect(created).toBe('<!-- knecht:start -->\nSecond run\n<!-- knecht:end -->')
    expect(outputs).toMatchObject({ number: 7, existing: false })
    expect(git.updatePullRequest).not.toHaveBeenCalled()
  })

  it('replaces only its marked part of an existing description', async () => {
    const { project, outputs } = await createPr('Reviewer notes\n\n<!-- knecht:start -->\nFirst run\n<!-- knecht:end -->\n\nMore notes')
    expect(outputs).toMatchObject({ existing: true })
    expect(git.updatePullRequest).toHaveBeenCalledWith(project, 7, {
      body: 'Reviewer notes\n\n<!-- knecht:start -->\nSecond run\n<!-- knecht:end -->\n\nMore notes',
    })
  })

  it('leaves a pull request someone else opened as it is', async () => {
    const { outputs } = await createPr('Opened by hand')
    expect(outputs).toMatchObject({ existing: true })
    expect(git.updatePullRequest).not.toHaveBeenCalled()
  })
})

describe('comment-pr', () => {
  it('comments on the pull request of the session', async () => {
    const { project, rt } = await createPr(null)
    const outputs = await commentPrAction.run({ type: 'comment-pr', id: 'c', body: 'More updates' }, rt)
    expect(git.commentOnPullRequest).toHaveBeenCalledWith(project, 7, 'More updates')
    expect(outputs).toEqual({ url: 'https://x/pull/7#issuecomment-1' })
  })

  it('fails without a pull request in the session', async () => {
    const { rt } = runtime()
    await expect(commentPrAction.run({ type: 'comment-pr', id: 'c', body: 'x' }, rt)).rejects.toThrow(/needs an open pull request/)
  })
})
