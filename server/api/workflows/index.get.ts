import { listWorkflowRows } from '#server/stores/workflows'
import { workflowIssues } from '#server/workflows/schema'
import { ensureStepIds } from '#shared/utils/workflow'
import { defineEventHandler } from 'h3'

// The draft is returned exactly as stored: the editor diffs against it.
export default defineEventHandler(() => {
  return listWorkflowRows()
    // Same deterministic id assignment as the engine, so steps.<id> outputs exist for pre-id rows.
    .map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      steps: ensureStepIds(row.steps),
      draftSteps: row.draftSteps,
      issues: workflowIssues(row),
      enabled: row.enabled,
      repliesEnabled: row.repliesEnabled,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
    }))
})
