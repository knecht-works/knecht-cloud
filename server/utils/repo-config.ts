import { parse } from 'yaml'
import { z } from 'zod'
import { REPO_CONFIG_FILE, type EnvOverrides, type RepoConfig } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { envSettings } from '#server/utils/project-config'
import type { ReadFile } from '#server/utils/env-detect'

const fileSchema = z.strictObject({
  stack: z.strictObject({
    php: envSettings.phpVersion.optional(),
    node: envSettings.nodeVersion.optional(),
    packageManager: envSettings.packageManager.optional(),
    database: envSettings.database.optional(),
  }).optional(),
  persistentFolders: envSettings.sharedFolders.optional(),
  bootCommands: z
    .array(z.string().trim().min(1, 'Is empty').refine(command => !command.includes('\n'), 'Each entry is one command on one line'))
    .transform(commands => commands.join('\n'))
    .pipe(envSettings.bootCommands)
    .optional(),
  devServer: z.strictObject({
    command: envSettings.devServer.min(1, 'Is empty'),
    port: z.string()
      .regex(/^\d+$/, 'Is not a port number')
      .transform(Number)
      .pipe(envSettings.previewPort)
      .refine(port => port !== PREVIEW_FORWARD_PORT, `Port ${PREVIEW_FORWARD_PORT} is reserved for the preview`),
  }).optional(),
  baseUrls: z.enum(['env', 'database']).optional(),
})

const toSettings = (file: z.infer<typeof fileSchema>) => ({
  phpVersion: file.stack?.php,
  nodeVersion: file.stack?.node,
  packageManager: file.stack?.packageManager,
  database: file.stack?.database,
  sharedFolders: file.persistentFolders,
  bootCommands: file.bootCommands,
  devServer: file.devServer?.command,
  previewPort: file.devServer?.port,
  urlMode: file.baseUrls === 'database' ? 'rewrite' : file.baseUrls,
}) satisfies { [K in keyof EnvOverrides]: RepoConfig[K] | undefined }

export function readRepoConfig(readFile: ReadFile): { repoConfig?: RepoConfig, configError?: string } {
  const text = readFile(REPO_CONFIG_FILE)
  if (text === null) return {}
  let doc: unknown
  try {
    // Every scalar stays text: YAML's own typing would turn `php: 8.0` into 8.
    doc = parse(text, { schema: 'failsafe' }) ?? {}
  }
  catch (e) {
    return { configError: `not valid YAML: ${(e as Error).message.split('\n')[0]}` }
  }
  const { data, error } = fileSchema.safeParse(doc)
  if (error) return { configError: error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join(': ')).join('; ') }
  return { repoConfig: toSettings(data) }
}
