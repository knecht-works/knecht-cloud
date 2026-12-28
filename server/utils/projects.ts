import { join } from 'node:path'
import { deleteEnv } from '#server/daemon/envs'
import { dropDbBase } from '#server/daemon/db-base'
import { removeSandboxTree } from '#server/daemon/sandbox-files'
import { cancelFollowupWork } from '#server/daemon/followups'
import { cancelRun } from '#server/daemon/runner'
import { projectMemoryDir } from '#server/utils/agent-memory'
import { dataDir, projectSharedDir } from '#server/utils/storage'
import { removeAttachments } from '#server/utils/attachments'
import { removeRunLogs } from '#server/utils/run-logs'
import { deleteProjectCascade } from '#server/stores/projects'
import { listSessionIds } from '#server/stores/sessions'
import { listProjectRunIds, listRunningWorkflowRunIds } from '#server/stores/runs'
import { listFollowupIds } from '#server/stores/followups'

export function deleteProject(id: number): Promise<void> {
  const sessionIds = listSessionIds(id)
  const runIds = listProjectRunIds(id)
  for (const runId of listRunningWorkflowRunIds(id)) cancelRun(runId)
  for (const sessionId of sessionIds) cancelFollowupWork({ sessionId })

  removeAttachments(listFollowupIds({ sessionIds }))
  dropDbBase(id)
  deleteProjectCascade(id, sessionIds)
  removeRunLogs(runIds)

  return cleanupFiles(id, sessionIds)
}

// Sequential on purpose: ddev does not take parallel deletes well.
async function cleanupFiles(projectId: number, sessionIds: number[]): Promise<void> {
  const report = (e: Error) => console.error(`[projects] cleanup after disconnecting project ${projectId} failed (the GC picks up the rest):`, e.message)
  for (const sessionId of sessionIds) {
    await deleteEnv(sessionId).catch(report)
  }
  // Not projectDumpDir(): that one mkdirs the folder it names.
  for (const dir of [join(dataDir(), 'dumps', String(projectId)), projectSharedDir(projectId), projectMemoryDir(projectId)]) {
    await removeSandboxTree(dir).catch(report)
  }
}
