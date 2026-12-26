import type { Project, Session } from '#server/db/schema'
import { pushBranch } from '#server/daemon/git'
import { gitProvider } from '#server/git'
import type { PullRequest } from '#server/git/types'
import { attachPullRequest, withSessionFooter } from '#server/utils/sessions'
import { updateRun } from '#server/stores/runs'
import { sessionBase, updateSession } from '#server/stores/sessions'
import type { ActionRuntime } from '#server/workflows/actions/types'

export interface PullRequestDraft {
  sandbox: ActionRuntime['sandbox']
  branch: string
  title: string
  body: string
  runId?: number
}

// Null when the branch has no commits over the base.
export async function openPullRequest(project: Project, session: Session, { sandbox, branch, title, body, runId }: PullRequestDraft): Promise<PullRequest | null> {
  const git = gitProvider(project)
  await pushBranch(sandbox, branch, await git.credentials(project))
  const pr = await git.createPullRequest(project, { title, body: withSessionFooter(body, session.id), head: branch, base: sessionBase(session, project) })
  if (!pr) return null
  updateSession(session.id, { branch })
  attachPullRequest(session, project, pr, title)
  if (runId !== undefined) updateRun(runId, { branch, prUrl: pr.url })
  return pr
}
