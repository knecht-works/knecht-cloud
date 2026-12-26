import { updateProjectConfig, requireProject } from '#server/stores/projects'
import { assertDevServerConfig, projectConfigSchema } from '#server/utils/project-config'
import { refreshFramework } from '#server/utils/framework'
import { gitProvider } from '#server/git'
import { defineEventHandler, readBody, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { onSecurityChecksChanged } from '#server/utils/security'
import { dropAgentSettings } from '#server/utils/project-setup'

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)

  const result = projectConfigSchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid project config' })
  }
  assertDevServerConfig({ ...project, ...result.data })

  const branch = result.data.defaultBranch
  const branchChanged = !!branch && branch !== project.defaultBranch
  if (branchChanged) {
    const branches = await gitProvider(project).listBranches(project).catch(() => {
      throw createError({ statusCode: 502, statusMessage: `Could not reach the repository of ${project.fullName}` })
    })
    if (!branches.includes(branch)) {
      throw createError({ statusCode: 400, statusMessage: `Branch ${branch} does not exist in ${project.fullName}` })
    }
  }

  await dropAgentSettings(project, result.data)
  const updated = updateProjectConfig(id, result.data)

  if (!updated) {
    throw createError({ statusCode: 404, statusMessage: 'Project not found' })
  }
  // The framework is read from the default branch.
  if (branchChanged) refreshFramework(updated).catch(() => {})
  if (branchChanged || result.data.securityNpm !== undefined || result.data.securityNpmDir !== undefined) onSecurityChecksChanged(updated)

  return updated
})
