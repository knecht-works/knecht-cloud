import { z } from 'zod'
import { createError, defineEventHandler, readBody } from 'h3'
import { requireProject } from '#server/stores/projects'
import { getSecurityPlan } from '#server/stores/security-plans'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { fixActions, projectChecks, securityInputs, securityTriggerOf } from '#server/utils/security'
import { runSecurityTrigger } from '#server/utils/security-trigger'

const bodySchema = z.object({ workflowId: z.number().int().optional() })

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const result = bodySchema.safeParse(await readBody(event) ?? {})
  if (!result.success) zodBadRequest(result.error, 'Invalid security run request')
  const trigger = securityTriggerOf(project, result.data.workflowId)
  if (!trigger) throw createError({ statusCode: 409, statusMessage: 'No security workflow runs for this project' })
  const plan = getSecurityPlan(project.id)?.plan
  const checks = projectChecks(project)
  const actions = plan ? fixActions(plan) : []
  if (!plan || !actions.length) throw createError({ statusCode: 409, statusMessage: 'No update closes a security issue' })
  const [runId] = runSecurityTrigger(trigger, project, securityInputs(plan, actions, 'manual', checks.npmDir))
  if (!runId) throw createError({ statusCode: 409, statusMessage: 'The security workflow must be published and enabled' })
  return { runId }
})
