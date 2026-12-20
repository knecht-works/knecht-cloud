import { buildDiagnosisPrompt, DIAGNOSIS_INSTRUCTIONS, diagnosisSchema, stepLabel } from '#server/utils/run-diagnosis'
import { defineAiFeature, runAiFeature } from '#server/utils/ai-feature'
import { getRunView, setRunDiagnosis } from '#server/stores/runs'
import { aiConnection } from '#server/utils/ai-connection'
import { callTool, type ToolContext } from '#server/tools/registry'
import { getRunLogTool, getRunTool, getSessionLogsTool, getStepLogTool } from '#server/tools/runs'
import { getWorkflowTool } from '#server/tools/workflows'
import { isCompositeType, type Step } from '#shared/utils/workflow'

const SYSTEM: ToolContext = { actor: { kind: 'system' }, channel: 'daemon' }
const MAX_SUMMARY_CHARS = 280

const diagnosis = defineAiFeature({
  id: 'failure-diagnosis',
  model: 'fast',
  instructions: DIAGNOSIS_INSTRUCTIONS,
  tools: [getRunTool, getStepLogTool, getRunLogTool, getSessionLogsTool, getWorkflowTool],
  output: diagnosisSchema,
  maxSteps: 4,
})

export async function diagnoseRunFailure(runId: number): Promise<void> {
  const view = getRunView(runId)
  const finishedAt = view?.finishedAt
  const connection = aiConnection(view?.projectId)
  if (!connection.aiKeyEnc || !connection.aiModel || !finishedAt) return
  setRunDiagnosis(runId, finishedAt, { state: 'pending' })
  try {
    const fullRun = await callTool(getRunTool, { runId }, SYSTEM)
    const run = { ...fullRun, steps: fullRun.steps.filter(s => !s.replacedByRetry) }
    // A failed if/loop row only wraps its failed child, whose own row carries the log.
    const failed = run.steps.filter(s => s.status === 'failed' && !isCompositeType(s.type as Step['type']))
    const stepLogs = new Map(await Promise.all(failed.map(async s => [
      s.id,
      await callTool(getStepLogTool, { runId, stepId: s.id }, SYSTEM).then(l => l.text, () => ''),
    ] as const)))
    // A failure before the first step (e.g. while preparing the environment) has no failed step row.
    const runLogTail = failed.length ? undefined : (await callTool(getRunLogTool, { runId }, SYSTEM)).text

    const output = await runAiFeature(diagnosis, buildDiagnosisPrompt(run, stepLogs, runLogTail), SYSTEM, {
      projectId: view?.projectId,
      maxOutputTokens: 400,
      abortSignal: AbortSignal.timeout(60_000),
    })
    const cited = output.stepIds.flatMap(id => run.steps.find(s => s.id === id) ?? [])
    setRunDiagnosis(runId, finishedAt, {
      state: 'done',
      summary: output.summary.trim().slice(0, MAX_SUMMARY_CHARS),
      steps: (cited.length ? cited : failed).slice(0, 3).map(s => ({ id: s.id, stepId: s.stepId, label: stepLabel(s) })),
    })
  }
  catch (e) {
    console.warn(`[failure-diagnosis] run ${runId} skipped:`, (e as Error).message)
    setRunDiagnosis(runId, finishedAt, null)
  }
}
