import { z } from 'zod'
import { AGENT_INSTRUCTIONS_MAX, SETTINGS_LIMITS } from '#shared/utils/settings-limits'
import { DDEV_DATABASES, DDEV_PHP_VERSIONS, NODE_VERSION_PATTERN, PACKAGE_MANAGERS } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { PREVIEW_ACCESS } from '#shared/utils/preview-access'
import { ALERT_SEVERITIES } from '#shared/utils/security'
import { normalizeSharedFolder } from '#server/utils/storage'
import { createError } from 'h3'

// The values an environment setting takes, whether the API saves it or knecht.yaml sets it.
export const envSettings = {
  phpVersion: z.enum(DDEV_PHP_VERSIONS),
  nodeVersion: z.string().regex(NODE_VERSION_PATTERN, 'Node version is a major or major.minor'),
  packageManager: z.enum(PACKAGE_MANAGERS),
  database: z.enum(DDEV_DATABASES),
  devServer: z.string().trim().max(500),
  previewPort: z.number().int().min(1).max(65535),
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
    }),
  bootCommands: z.string().max(4000),
}

export const projectConfigSchema = z.object({
  envVars: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .optional(),
  defaultBranch: z.string().min(1).optional(),
  urlMode: z.enum(['env', 'rewrite']).optional(),
  sharedFolders: envSettings.sharedFolders.optional(),
  agentInstructions: z.string().max(AGENT_INSTRUCTIONS_MAX).optional(),
  autoMemory: z.boolean().optional(),
  bootCommands: envSettings.bootCommands.optional(),
  mentionsEnabled: z.boolean().optional(),
  mentionPreview: z.boolean().optional(),
  starterWorkflowId: z.number().int().nullable().optional(),
  phpVersion: envSettings.phpVersion.nullable().optional(),
  nodeVersion: envSettings.nodeVersion.nullable().optional(),
  packageManager: envSettings.packageManager.nullable().optional(),
  database: envSettings.database.nullable().optional(),
  devServer: envSettings.devServer.transform(v => v || null).nullable().optional(),
  previewPort: envSettings.previewPort.nullable().optional(),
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

// What the setup dialog sends, with the start of the preview and at the end.
export const setupSettingsSchema = projectConfigSchema.pick({
  envVars: true,
  bootCommands: true,
  phpVersion: true,
  nodeVersion: true,
  packageManager: true,
  database: true,
  devServer: true,
  previewPort: true,
  sharedFolders: true,
  urlMode: true,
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
