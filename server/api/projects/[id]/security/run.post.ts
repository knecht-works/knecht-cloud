import { createError, defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { getSecurityPlan } from '#server/stores/security-plans'
import { requireIntParam } from '#server/utils/http'
import { fixActions, projectChecks, securityInputs, securityTriggerOf } from '#server/utils/security'
import { fireTrigger } from '#server/utils/triggers'

export default defineEventHandler((event) => {
  const project = requireProject(requireIntParam(event))
  const trigger = securityTriggerOf(project)
  if (!trigger) throw createError({ statusCode: 409, statusMessage: 'No security workflow runs for this project' })
  const plan = getSecurityPlan(project.id)?.plan
  const checks = projectChecks(project)
  const actions = plan ? fixActions(plan) : []
  if (!plan || !actions.length) throw createError({ statusCode: 409, statusMessage: 'No update closes a security issue' })
  const [runId] = fireTrigger(trigger, { projectIds: [project.id], inputs: securityInputs(plan, actions, 'manual', checks.npmDir) })
  if (!runId) throw createError({ statusCode: 409, statusMessage: 'The security workflow must be published and enabled' })
  return { runId }
})
