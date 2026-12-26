import { commitAll } from '#server/daemon/git'
import { getBotIdentity } from '#server/utils/github-app'
import { defineAction, requiredText } from '#server/workflows/actions/types'

export const createCommitAction = defineAction({
  type: 'create-commit',
  params: {
    message: requiredText('Commit message is required'),
  },
  legacyKey: 'commit',
  async run(step, rt) {
    rt.log(`\n▶ create-commit: ${step.message}\n`)
    await rt.sandbox.ensureUp()
    const sha = await commitAll(rt.sandbox, step.message, { identity: await getBotIdentity() })
    if (sha) {
      rt.log(`Committed ${sha.slice(0, 8)}\n`)
      return { sha, created: true }
    }
    rt.log(`Nothing to commit, skipping\n`)
    return { created: false }
  },
})
