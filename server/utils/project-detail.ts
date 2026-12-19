import { statSync } from 'node:fs'
import type { Project } from '#server/db/schema'
import { gitProvider } from '#server/git'
import { withLinks } from '#server/stores/project-links'
import { getSessionRow } from '#server/stores/sessions'
import { uploadState } from '#server/utils/dump-upload'
import { faviconUrl } from '#server/utils/favicon'

export function projectDetail(project: Project) {
  const dbDumpSize = project.dbDumpPath ? statSync(project.dbDumpPath, { throwIfNoEntry: false })?.size ?? null : null
  const dbDumpSession = project.dbDumpSessionId ? { id: project.dbDumpSessionId, deleted: !getSessionRow(project.dbDumpSessionId) } : null
  return { ...withLinks([project])[0]!, favicon: faviconUrl(project), repoUrl: gitProvider(project).repoUrl(project), dbDumpSize, dbDumpSession, dbDumpUpload: uploadState(project) }
}
