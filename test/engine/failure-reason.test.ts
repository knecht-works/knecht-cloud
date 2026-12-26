import { expect, it } from 'vitest'
import { makeProject, makeRun } from '../helpers/db'
import { sessionStatusLine } from '~/utils/dashboard'

const { db, schema } = await import('#server/db')
const { failInterruptedRuns, getRunView } = await import('#server/stores/runs')

type Row = Partial<typeof schema.runSteps.$inferInsert>
function failedRun(...steps: Row[]) {
  const run = makeRun(makeProject(), [], { status: 'failed' })
  steps.forEach((s, i) => db.insert(schema.runSteps).values({ runId: run.id, stepIndex: i, stepId: `step_${i}`, type: 'bash', status: 'failed', ...s }).run())
  return { ...getRunView(run.id)!, hasEnv: false, hasPreviewTarget: false }
}

it('names the failed step and its error while there is no diagnosis', () => {
  const run = failedRun(
    { stepId: 'test', error: 'an earlier attempt', replacedByRetry: true },
    { stepId: 'each_page', type: 'loop', error: 'a step inside failed' },
    { stepId: 'boot_project', error: '\'ddev craft up\' exited with code 1' },
  )
  expect(sessionStatusLine(run)).toBe('The last run failed at boot_project: \'ddev craft up\' exited with code 1')
  expect(sessionStatusLine({ ...run, failureDiagnosis: { state: 'done', summary: 'Craft is missing.', steps: [] } })).toBe('Craft is missing.')
})

it('says that a restart cut the run off, also before its first step', () => {
  const run = makeRun(makeProject(), [], { status: 'running' })
  failInterruptedRuns('interrupted')
  expect(sessionStatusLine({ ...getRunView(run.id)!, hasEnv: false, hasPreviewTarget: false })).toContain('Knecht restarted')
})

it('points to the log when a run failed before its first step', () => {
  expect(sessionStatusLine(failedRun())).toContain('log')
})
