import { listProjects } from '#server/stores/projects'
import { backfillFrameworks } from '#server/utils/framework'
import { faviconUrl } from '#server/utils/favicon'
import { withLinks } from '#server/stores/project-links'
import { securitySummaries } from '#server/stores/security-plans'
import { ensureSecurityPlans } from '#server/utils/security'
import { gitProvider } from '#server/git'
import { getSettings } from '#server/utils/settings'
import { securityChecks } from '#shared/utils/security'
import { defineEventHandler } from 'h3'

export default defineEventHandler(async () => {
  const projects = listProjects()

  await backfillFrameworks(projects)
  const settings = getSettings()
  const byId = new Map(projects.map(p => [p.id, p]))
  const security = securitySummaries((id) => {
    const project = byId.get(id)
    return project ? securityChecks(project, settings).minSeverity : settings.securityMinSeverity
  })
  ensureSecurityPlans(projects, security)
  return withLinks(projects).map(({ envVars: _envVars, ...p }) => ({
    ...p,
    favicon: faviconUrl(p),
    repoUrl: gitProvider(p).repoUrl(p),
    security: security.get(p.id) ?? null,
  }))
})
