import { createBranch } from '#server/daemon/git'
import { defineAction, requiredText } from '#server/workflows/actions/types'
import { isBaseBranch, requireSession, updateSession } from '#server/stores/sessions'
import { updateRun } from '#server/stores/runs'

export const createBranchAction = defineAction({
  type: 'create-branch',
  params: {
    name: requiredText('Branch name is required'),
  },
  legacyKey: 'branch',
  async run(step, rt) {
    rt.log(`\n▶ create-branch: ${step.name}\n`)
    await rt.sandbox.ensureUp()
    // One session, one work branch: a later workflow (a review on its PR) must not re-point the shared checkout.
    const session = requireSession(rt.sessionId)
    const current = session.branch
    const kept = !!current && !isBaseBranch(current, session, rt.project)
    const name = kept ? current : step.name
    if (!kept) await createBranch(rt.sandbox, name)
    else if (name !== step.name) rt.log(`The session already works on ${name}: keeping it\n`)
    updateRun(rt.runId, { branch: name })
    updateSession(rt.sessionId, { branch: name })
    return { name }
  },
})
