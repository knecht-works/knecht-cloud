import { statSync } from 'node:fs'
import { backfillFrameworks } from '#server/utils/framework'
import { faviconUrl } from '#server/utils/favicon'
import { withLinks } from '#server/stores/project-links'
import { requireProject } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { gitProvider } from '#server/git'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  await backfillFrameworks([project])
  const dbDumpSize = project.dbDumpPath ? statSync(project.dbDumpPath, { throwIfNoEntry: false })?.size ?? null : null
  const dbDumpSession = project.dbDumpSessionId ? { id: project.dbDumpSessionId, deleted: !getSessionRow(project.dbDumpSessionId) } : null
  return { ...withLinks([project])[0]!, favicon: faviconUrl(project), repoUrl: gitProvider(project).repoUrl(project), dbDumpSize, dbDumpSession }
})
