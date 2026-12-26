import { gitProvider } from '#server/git'
import { listSessionObjectRows } from '#server/stores/session-objects'
import { ActionError, defineAction, requiredText } from '#server/workflows/actions/types'

export const commentPrAction = defineAction({
  type: 'comment-pr',
  params: {
    body: requiredText('Comment is required'),
  },
  async run(step, rt) {
    const pr = listSessionObjectRows(rt.sessionId).find(o =>
      o.kind === 'pull_request' && o.status === 'open' && o.projectId === rt.project.id && o.integration === rt.project.repoProvider)
    if (!pr) throw new ActionError('comment-pr needs an open pull request in this session: open one with a pull request step first, or trigger on a pull request')
    rt.log(`\n▶ comment-pr: #${pr.key}\n`)
    const { url } = await gitProvider(rt.project).commentOnPullRequest(rt.project, Number(pr.key), step.body)
    rt.log(`Commented: ${url}\n`)
    return { url }
  },
})
