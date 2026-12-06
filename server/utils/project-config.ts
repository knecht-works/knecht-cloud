import { z } from 'zod'
import { AGENT_INSTRUCTIONS_MAX, SETTINGS_LIMITS } from '#shared/utils/settings-limits'
import { DDEV_DATABASES, DDEV_PHP_VERSIONS, NODE_VERSION_PATTERN, PACKAGE_MANAGERS } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { PREVIEW_ACCESS } from '#shared/utils/preview-access'
import { ALERT_SEVERITIES } from '#shared/utils/security'
import { normalizeSharedFolder } from '#server/utils/storage'
import { createError } from 'h3'

export const projectConfigSchema = z.object({
  envVars: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .optional(),
  defaultBranch: z.string().min(1).optional(),
  urlMode: z.enum(['env', 'rewrite']).optional(),
  sharedFolders: z
    .array(z.string())
    .max(20)
    .transform((folders, ctx) => {
      const normalized = folders.map(normalizeSharedFolder)
      if (normalized.includes(null)) {
        ctx.addIssue({ code: 'custom', message: 'Invalid folder path' })
        return z.NEVER
      }
      return [...new Set(normalized as string[])]
    })
    .optional(),
  agentInstructions: z.string().max(AGENT_INSTRUCTIONS_MAX).optional(),
  bootCommands: z.string().max(4000).optional(),
  mentionsEnabled: z.boolean().optional(),
  mentionPreview: z.boolean().optional(),
  starterWorkflowId: z.number().int().nullable().optional(),
  phpVersion: z.enum(DDEV_PHP_VERSIONS).nullable().optional(),
  nodeVersion: z.string().regex(NODE_VERSION_PATTERN, 'Node version is a major or major.minor').nullable().optional(),
  packageManager: z.enum(PACKAGE_MANAGERS).nullable().optional(),
  database: z.enum(DDEV_DATABASES).nullable().optional(),
  devServer: z.string().trim().max(500).transform(v => v || null).nullable().optional(),
  previewPort: z.number().int().min(1).max(65535).nullable().optional(),
  previewAccess: z.enum(PREVIEW_ACCESS).nullable().optional(),
  shareLinkHours: z.number().int().min(SETTINGS_LIMITS.shareLinkHours.min).max(SETTINGS_LIMITS.shareLinkHours.max).nullable().optional(),
  securityMinSeverity: z.enum(ALERT_SEVERITIES).nullable().optional(),
  securityNpm: z.boolean().nullable().optional(),
  securityNpmDir: z.string().max(200).transform((dir, ctx) => {
    if (!dir.trim()) return ''
    const normalized = normalizeSharedFolder(dir)
    if (normalized === null) {
      ctx.addIssue({ code: 'custom', message: 'Invalid folder path' })
      return z.NEVER
    }
    return normalized
  }).optional(),
})

export function assertDevServerConfig(config: { devServer?: string | null, previewPort?: number | null }): void {
  if (config.devServer && config.previewPort == null) {
    throw createError({ statusCode: 400, statusMessage: 'A dev server needs a preview port' })
  }
  // The forwarder's own port: it would forward to itself.
  if (config.previewPort === PREVIEW_FORWARD_PORT) {
    throw createError({ statusCode: 400, statusMessage: `Port ${PREVIEW_FORWARD_PORT} is reserved for the preview` })
  }
}
