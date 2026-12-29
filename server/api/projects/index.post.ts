import { z } from 'zod'
import { createProject, getProjectByRepo } from '#server/stores/projects'
import { REPO_PROVIDERS } from '#shared/utils/integrations'
import { projectEnv } from '#shared/utils/env-spec'
import { frameworkUrlMode } from '#shared/utils/frameworks'
import type { ProjectMeta } from '#server/utils/framework'
import { gitProvider } from '#server/git'
import { assertDevServerConfig, setupSettingsSchema } from '#server/utils/project-config'
import { ensureSecurityPlans } from '#server/utils/security'
import { defineEventHandler, readBody, createError } from 'h3'

const bodySchema = z.object({
  repoProvider: z.enum(REPO_PROVIDERS),
  repoId: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  fullName: z.string().min(1),
  defaultBranch: z.string().min(1),
  private: z.boolean(),
}).extend(setupSettingsSchema.shape)

export default defineEventHandler(async (event) => {
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid project data' })
  }
  assertDevServerConfig(result.data)

  if (getProjectByRepo(result.data.repoProvider, result.data.repoId)) {
    throw createError({ statusCode: 409, statusMessage: 'Repo is already connected' })
  }

  let meta: ProjectMeta | undefined
  try {
    meta = await gitProvider(result.data).projectMeta(result.data, result.data.defaultBranch)
  }
  catch {
    // Connect anyway, the backfill retries.
  }

  const { urlMode } = projectEnv({ urlMode: frameworkUrlMode(meta?.framework), ddevEnv: meta?.ddevEnv ?? null })
  const project = createProject({ ...result.data, ...meta, urlMode: urlMode.value, setup: { sessionId: null } })
  ensureSecurityPlans([project])
  return project
})
