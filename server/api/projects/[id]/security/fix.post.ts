import { createError, defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { getSecurityPlan } from '#server/stores/security-plans'
import { requireIntParam } from '#server/utils/http'
import { projectChecks, securityFixInputs } from '#server/utils/security'
import { SECURITY_WORKFLOW_STEPS } from '#server/utils/security-trigger'
import { resolveSession } from '#server/utils/sessions'
import { queueSessionRun } from '#server/utils/session-runs'

export default defineEventHandler((event) => {
  const project = requireProject(requireIntParam(event))
  const plan = getSecurityPlan(project.id)?.plan
  const inputs = plan && securityFixInputs(plan, projectChecks(project))
  if (!inputs) throw createError({ statusCode: 409, statusMessage: 'No update closes a security issue' })
  const run = queueSessionRun(project, resolveSession(project, null, null), false, { name: 'Fix security issues', steps: SECURITY_WORKFLOW_STEPS, inputs })
  return { runId: run.id }
})
