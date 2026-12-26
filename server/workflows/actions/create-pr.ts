import { z } from 'zod'
import type { Step } from '#shared/utils/workflow'
import { pushBranch } from '#server/daemon/git'
import { gitProvider } from '#server/git'
import type { PullRequest } from '#server/git/types'
import { brokenPreviewLinks, withoutLinks } from '#server/utils/preview-links'
import { defineAction, requiredText } from '#server/workflows/actions/types'
import { updateRun } from '#server/stores/runs'
import { requireSession, sessionBase } from '#server/stores/sessions'
import { attachPullRequest, withSessionFooter } from '#server/utils/sessions'

export const createPrAction = defineAction({
  type: 'create-pr',
  params: {
    title: requiredText('Title is required'),
    body: z.string().default(''),
  },
  yaml: z.object({ 'create-pr': z.object({ title: requiredText('Title is required'), description: z.string().default('') }) })
    .transform(({ 'create-pr': p }): Step => ({ type: 'create-pr', title: p.title, body: p.description })),
  legacyKey: 'pr',
  async run(step, rt) {
    const branch = (rt.ctx.branch as { name?: string } | undefined)?.name
    if (!branch) throw new Error('create-pr requires a preceding create-branch step')
    rt.log(`\n▶ create-pr: ${step.title}\n`)
    // Fresh token: the run may have outlived the 1h token from checkout.
    const git = gitProvider(rt.project)
    const credentials = await git.credentials(rt.project)
    await rt.sandbox.ensureUp()
    await pushBranch(rt.sandbox, branch, credentials)
    const broken = await brokenPreviewLinks(requireSession(rt.sessionId), step.body)
    for (const b of broken) rt.log(`Removed a link that does not lead to a working page: ${b.url} (${b.reason})\n`)
    const block = `${BLOCK_START}\n${withSessionFooter(withoutLinks(step.body, broken), rt.sessionId)}\n${BLOCK_END}`
    let pr: PullRequest | null
    try {
      pr = await git.createPullRequest(rt.project, {
        title: step.title,
        body: block,
        head: branch,
        base: sessionBase(requireSession(rt.sessionId), rt.project),
      })
      const body = pr?.existing ? replaceBlock(pr.body, block) : null
      if (pr && body !== null) await git.updatePullRequest(rt.project, pr.number, { body })
    }
    catch (e) {
      throw new Error(`create-pr failed: ${(e as Error).message}`, { cause: e })
    }
    if (!pr) {
      rt.log(`No changes to open a PR for, skipping\n`)
      return
    }
    updateRun(rt.runId, { prUrl: pr.url })
    attachPullRequest(requireSession(rt.sessionId), rt.project, pr, step.title)
    rt.log(`${pr.existing ? 'Pushed to existing' : 'Opened'} PR #${pr.number}: ${pr.url}\n`)
    return { url: pr.url, number: pr.number, existing: pr.existing }
  },
})

const BLOCK_START = '<!-- knecht:start -->'
const BLOCK_END = '<!-- knecht:end -->'

// Only the marked block is Knecht's: what people write around it stays, and a pull request without it is not Knecht's.
function replaceBlock(body: string, block: string): string | null {
  const start = body.indexOf(BLOCK_START)
  const end = start < 0 ? -1 : body.indexOf(BLOCK_END, start)
  if (end < 0) return null
  return body.slice(0, start) + block + body.slice(end + BLOCK_END.length)
}
