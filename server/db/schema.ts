import { sql } from 'drizzle-orm'
import { blob, customType, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { ENV_STATES, ENV_TRANSITIONS, SESSION_TIERS } from '../../shared/utils/session'
import type { RunDiagnosis } from '../../shared/utils/run'
import type { EnvVar } from '../../shared/utils/env'
import type { AgentRequest } from '../../shared/utils/agent-requests'
import type { ProjectSetupState } from '../../shared/utils/setup'
import { DDEV_DATABASES, PACKAGE_MANAGERS, type DetectedEnv } from '../../shared/utils/env-spec'
import { INTEGRATION_IDS, OBJECT_KINDS, REPO_PROVIDERS, TRACKER_IDS, TRIGGER_SOURCES, type TriggerSource } from '../../shared/utils/integrations'
import type { ScheduleTriggerConfig, StoredTriggerConfig, TriggerConfig } from '../../shared/utils/trigger-form'
import type { Step } from '../../shared/utils/workflow'
import { PREVIEW_ACCESS } from '../../shared/utils/preview-access'
import { ITEM_STATUSES, RUN_STATUSES, RUN_STEP_STATUSES, TURN_STATUSES } from '../../shared/utils/status'
import { MCP_AUTH_MODES } from '../../shared/utils/mcp'
import type { ProjectPlan } from '@knecht-works/bote'
import { ALERT_SEVERITIES } from '../../shared/utils/security'
import { NOTE_ORIGINS } from '../../shared/utils/memory'
import { AGENT_CONFIG_SOURCES } from '../../shared/utils/agent-config'
import { decrypt, encrypt } from '../utils/crypto'

// null: stored under another NUXT_SESSION_PASSWORD. An empty list is the column's SQL default and
// stays plain, so a project without variables survives a changed password.
const encryptedEnvVars = customType<{ data: EnvVar[] | null, driverData: string }>({
  dataType: () => 'text',
  toDriver: vars => vars?.length ? encrypt(JSON.stringify(vars)) : '[]',
  fromDriver: (stored) => {
    try {
      return JSON.parse(stored.startsWith('[') ? stored : decrypt(stored)) as EnvVar[]
    }
    catch {
      return null
    }
  },
})

export interface DdevEnv {
  webserver: string | null
  phpVersion: string | null
  dbType: string | null
  dbVersion: string | null
  nodeVersion: string | null
  packageManager: string | null
  detected?: DetectedEnv
}

export interface DbBase {
  volume: string
  database: string
  builtAt: string
}

export type DbBuildStep = 'starting' | 'copying' | 'importing' | 'emptying' | 'exporting' | 'finishing'

/** `first`: the import of a dump just uploaded, which a cancel removes along with it. */
export type DbBuildSource = { from: 'dump', first?: true } | { from: 'session', sessionId: number }

export type DbBuild = DbBuildSource & (
  | { state: 'running', builder: string, step: DbBuildStep, importingSince?: string, percent?: number }
  | { state: 'failed', error: string, step?: DbBuildStep, interrupted?: true }
)

export const projects = sqliteTable('projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),

  repoProvider: text('repo_provider', { enum: REPO_PROVIDERS }).notNull().default('github'),
  repoId: text('repo_id').notNull(),
  owner: text('owner').notNull(),
  name: text('name').notNull(),
  fullName: text('full_name').notNull(),
  defaultBranch: text('default_branch').notNull(),
  private: integer('private', { mode: 'boolean' }).notNull().default(false),

  framework: text('framework'),
  frameworkVersion: text('framework_version'),
  ddevEnv: text('ddev_env', { mode: 'json' }).$type<DdevEnv>(),
  // '' = the repo scan found nothing (stops the backfill from re-hitting GitHub); null = unresolved.
  favicon: text('favicon'),

  envVars: encryptedEnvVars('env_vars')
    .notNull()
    .default(sql`'[]'`),
  urlMode: text('url_mode', { enum: ['env', 'rewrite'] })
    .notNull()
    .default('env'),
  dbDumpPath: text('db_dump_path'),
  dbDumpSessionId: integer('db_dump_session_id'),
  dbImported: integer('db_imported', { mode: 'boolean' }).notNull().default(false),
  dbBase: text('db_base', { mode: 'json' }).$type<DbBase>(),
  dbBuild: text('db_build', { mode: 'json' }).$type<DbBuild>(),
  // Rows the dump in use still holds that no base built from it may keep.
  dbEmptyTables: text('db_empty_tables', { mode: 'json' }).$type<string[]>(),
  sharedFolders: text('shared_folders', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  agentInstructions: text('agent_instructions').notNull().default(''),
  // Off: only people change the notes, agents still read them.
  autoMemory: integer('auto_memory', { mode: 'boolean' }).notNull().default(true),

  bootCommands: text('boot_commands').notNull().default(''),

  phpVersion: text('php_version'),
  nodeVersion: text('node_version'),
  packageManager: text('package_manager', { enum: PACKAGE_MANAGERS }),
  database: text('database', { enum: DDEV_DATABASES }),
  devServer: text('dev_server'),
  previewPort: integer('preview_port'),
  previewAccess: text('preview_access', { enum: PREVIEW_ACCESS }),
  shareLinkHours: integer('share_link_hours'),

  // null takes the global setting.
  securityMinSeverity: text('security_min_severity', { enum: ALERT_SEVERITIES }),
  securityNpm: integer('security_npm', { mode: 'boolean' }),
  securityNpmDir: text('security_npm_dir').notNull().default(''),

  // Null once the setup is saved or skipped.
  setup: text('setup', { mode: 'json' }).$type<ProjectSetupState>(),

  mentionsEnabled: integer('mentions_enabled', { mode: 'boolean' }).notNull().default(true),
  mentionPreview: integer('mention_preview', { mode: 'boolean' }).notNull().default(true),
  // PRAGMA foreign_keys is off, so onDelete is declarative; the delete route nulls this.
  starterWorkflowId: integer('starter_workflow_id')
    .references(() => workflows.id, { onDelete: 'set null' }),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  uniqueIndex('projects_repo_idx').on(table.repoProvider, table.repoId),
])

export type Project = typeof projects.$inferSelect
export type NewProject = typeof projects.$inferInsert

// Which external container of an integration (for example a Jira project) feeds a project.
// An external container feeds at most one project.
export const projectLinks = sqliteTable('project_links', {
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteProject removes links.
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  integration: text('integration', { enum: INTEGRATION_IDS }).notNull(),
  externalKey: text('external_key').notNull(),
  externalName: text('external_name'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  primaryKey({ columns: [table.projectId, table.integration] }),
  uniqueIndex('project_links_target_idx').on(table.integration, table.externalKey),
])

export type ProjectLink = typeof projectLinks.$inferSelect

// With the turn that asked: a cancel of it drops the request, and the answer continues it.
export type StoredAgentRequest = AgentRequest & {
  followupId: number
  // Kept until nothing is open any more. For an env variable only whether it is empty.
  answer?: string
}

// Env paths keep the `run-<id>` prefix with the SESSION id: the migration seeded one session per run.
export const sessions = sqliteTable('sessions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),

  status: text('status', { enum: ['open', 'closed'] })
    .notNull()
    .default('open'),

  branch: text('branch'),
  // Pinned at creation: what a new work branch starts from and its PR targets, even after the project's default changes.
  baseBranch: text('base_branch'),
  commitSha: text('commit_sha'),

  envState: text('env_state', { enum: ENV_STATES })
    .notNull()
    .default('down'),
  // Set while an operation runs, so a restart finds the one it cut short.
  envOperation: text('env_operation', { enum: ENV_TRANSITIONS }),
  previewHosts: text('preview_hosts', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  // Also the guard against a second run re-importing the dump over the live DB.
  tier: text('tier', { enum: SESSION_TIERS })
    .notNull()
    .default('code'),
  // Pinned at checkout: the proxy must match what was baked into the env.
  urlMode: text('url_mode', { enum: ['env', 'rewrite'] }),
  // Pinned at first boot for the same reason.
  previewPort: integer('preview_port'),
  previewLastSeen: integer('preview_last_seen', { mode: 'timestamp' }),
  // False once someone stopped or archived the environment by hand: then only a guest or a share link wakes it.
  wakeOnVisit: integer('wake_on_visit', { mode: 'boolean' })
    .notNull()
    .default(true),
  shareExpiresAt: integer('share_expires_at', { mode: 'timestamp' }),
  // The chat thread's session at the agent. Workflow ai steps never use it: each gets a fresh one.
  agentSessionId: text('agent_session_id'),
  // Written by /compact, read once by the next turn as the fresh session's opening context.
  agentHandover: text('agent_handover'),
  // What fresh-context runs found, handed to the main conversation on its next turn.
  agentNotes: text('agent_notes'),
  agentRequests: text('agent_requests', { mode: 'json' })
    .$type<StoredAgentRequest[]>()
    .notNull()
    .default(sql`'[]'`),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  closedAt: integer('closed_at', { mode: 'timestamp' }),
}, table => [
  index('sessions_project_id_idx').on(table.projectId),
  index('sessions_env_state_idx').on(table.envState),
])

export type Session = typeof sessions.$inferSelect
export type NewSession = typeof sessions.$inferInsert

// An object belongs to at most one session per project; a session can hold several (a ticket and its PR).
export const sessionObjects = sqliteTable('session_objects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  integration: text('integration', { enum: INTEGRATION_IDS }).notNull(),
  kind: text('kind', { enum: OBJECT_KINDS }).notNull(),
  key: text('key').notNull(),
  url: text('url'),
  title: text('title'),
  status: text('status', { enum: ['open', 'closed'] })
    .notNull()
    .default('open'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  uniqueIndex('session_objects_object_idx').on(table.projectId, table.integration, table.kind, table.key),
  index('session_objects_session_id_idx').on(table.sessionId),
])

export type SessionObjectRow = typeof sessionObjects.$inferSelect

export const runs = sqliteTable('runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  // PRAGMA foreign_keys is off, so the cascade is declarative; the delete routes clean up.
  sessionId: integer('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  workflow: text('workflow').notNull(),
  title: text('title'),
  // FK actions are declarative only; the delete route nulls this explicitly.
  workflowId: integer('workflow_id')
    .references(() => workflows.id, { onDelete: 'set null' }),
  status: text('status', { enum: RUN_STATUSES })
    .notNull()
    .default('queued'),
  // 'mention' rows are executed by their follow-up, never handed to the runner by the dispatcher.
  kind: text('kind', { enum: ['workflow', 'mention'] })
    .notNull()
    .default('workflow'),
  trigger: text('trigger'),
  // The object whose event caused the run; null for work started without one.
  objectId: integer('object_id')
    .references(() => sessionObjects.id, { onDelete: 'set null' }),
  triggerId: integer('trigger_id')
    .references(() => triggers.id, { onDelete: 'set null' }),
  branch: text('branch'),
  prUrl: text('pr_url'),
  failureDiagnosis: text('failure_diagnosis', { mode: 'json' }).$type<RunDiagnosis>(),
  // The object's update time as delivered, to the second: a trigger runs once per version of an object.
  objectVersion: text('object_version'),
  inputs: text('inputs', { mode: 'json' }).$type<Record<string, string | string[]>>(),
  // Who handed the object to Knecht for this run, in the integration's ids: Knecht hands it back to them.
  actor: text('actor', { mode: 'json' }).$type<{ id: string, name: string }>(),
  steps: text('steps', { mode: 'json' }).$type<Step[]>(),
  resetCheckout: integer('reset_checkout', { mode: 'boolean' }).notNull().default(false),
  startSha: text('start_sha'),
  endSha: text('end_sha'),
  log: text('log').notNull().default(''),
  retryLogStarts: text('retry_log_starts', { mode: 'json' })
    .$type<number[]>()
    .notNull()
    .default(sql`'[]'`),
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  index('runs_project_id_idx').on(table.projectId),
  index('runs_status_idx').on(table.status),
  index('runs_workflow_id_idx').on(table.workflowId),
  index('runs_session_id_idx').on(table.sessionId),
  index('runs_workflow_version_idx').on(table.workflowId, table.sessionId, table.objectId, table.objectVersion),
])

export type Run = typeof runs.$inferSelect
export type NewRun = typeof runs.$inferInsert

export const runSteps = sqliteTable('run_steps', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: integer('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
  stepIndex: integer('step_index').notNull(),
  stepId: text('step_id').notNull(),
  type: text('type').notNull(),
  // The runner's resume logic only looks at 'workflow' rows.
  origin: text('origin', { enum: ['workflow', 'followup'] })
    .notNull()
    .default('workflow'),
  status: text('status', { enum: RUN_STEP_STATUSES })
    .notNull()
    .default('running'),
  params: text('params', { mode: 'json' }).$type<Record<string, unknown>>(),
  outputs: text('outputs', { mode: 'json' }).$type<Record<string, unknown>>(),
  error: text('error'),
  attempt: integer('attempt').notNull().default(1),
  // Captured before the row is inserted so the step banner is the first thing at the offset.
  logStart: integer('log_start'),
  replacedByRetry: integer('replaced_by_retry', { mode: 'boolean' }).notNull().default(false),
  parentStepId: text('parent_step_id'),
  iteration: integer('iteration'),
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
}, table => [
  index('run_steps_run_id_idx').on(table.runId),
])

export interface Attachment {
  name: string
  size: number
  type: string
}

export const followups = sqliteTable('followups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  runId: integer('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
  prompt: text('prompt').notNull(),
  // Overrides settings.aiModel for this turn only.
  model: text('model'),
  // The files live under followupAttachmentsDir(id); the row only knows what is there.
  attachments: text('attachments', { mode: 'json' })
    .$type<Attachment[]>()
    .notNull()
    .default(sql`'[]'`),
  requestedBy: text('requested_by'),
  // The comment a mention follow-up answers.
  objectId: integer('object_id')
    .references(() => sessionObjects.id, { onDelete: 'set null' }),
  replyTo: text('reply_to', { mode: 'json' }).$type<{ thread: string | null, person: { id: string, name: string } }>(),
  origin: text('origin', { enum: ['dashboard', 'mention', 'agent', 'workflow'] })
    .notNull()
    .default('dashboard'),
  freshContext: integer('fresh_context', { mode: 'boolean' }).notNull().default(false),
  previewAction: text('preview_action', { enum: ['start', 'restart', 'rebuild', 'check', 'save'] }),
  status: text('status', { enum: TURN_STATUSES })
    .notNull()
    .default('queued'),
  error: text('error'),
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  index('followups_run_id_idx').on(table.runId),
  index('followups_session_id_idx').on(table.sessionId),
  index('followups_status_idx').on(table.status),
])

export type Followup = typeof followups.$inferSelect
export type NewFollowup = typeof followups.$inferInsert

export const AGENT_ITEM_TYPES = ['message', 'tool', 'usage', 'notice', 'divider', 'steer'] as const
export type AgentItemType = (typeof AGENT_ITEM_TYPES)[number]

// One row per transcript item of a chat turn; the user's message is the follow-up row itself.
export const agentItems = sqliteTable('agent_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  followupId: integer('followup_id')
    .notNull()
    .references(() => followups.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  type: text('type', { enum: AGENT_ITEM_TYPES }).notNull(),
  // The message text, the tool title, the notice, or the divider label.
  text: text('text').notNull().default(''),
  kind: text('kind'),
  status: text('status', { enum: ITEM_STATUSES }),
  subagentId: text('subagent_id'),
  parentSubagentId: text('parent_subagent_id'),
  input: text('input', { mode: 'json' }).$type<unknown>(),
  // Capped at a few KB when written; the full output is never kept.
  output: text('output'),
  diff: text('diff', { mode: 'json' }).$type<{ path: string, oldText: string | null, newText: string }>(),
  locations: text('locations', { mode: 'json' }).$type<string[]>(),
  cost: real('cost'),
  tokens: text('tokens', { mode: 'json' }).$type<{ used: number, size: number }>(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  index('agent_items_followup_id_idx').on(table.followupId),
  index('agent_items_session_id_idx').on(table.sessionId),
])

export type AgentItem = typeof agentItems.$inferSelect

export const workflows = sqliteTable('workflows', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  description: text('description').notNull().default(''),
  steps: text('steps', { mode: 'json' })
    .$type<Step[]>()
    .notNull()
    .default(sql`'[]'`),
  draftSteps: text('draft_steps', { mode: 'json' }).$type<Step[]>(),
  publishedAt: integer('published_at', { mode: 'timestamp' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  repliesEnabled: integer('replies_enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type WorkflowRow = typeof workflows.$inferSelect
export type NewWorkflowRow = typeof workflows.$inferInsert

export const knechte = sqliteTable('knechte', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  description: text('description').notNull(),
  instructions: text('instructions').notNull(),
  // File name without extension in app/assets/knechte; null shows the default one.
  avatar: text('avatar'),
  // Off: no agent can call it, and its name stays taken.
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  // Off: only people change the notes, agents still read them.
  autoMemory: integer('auto_memory', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type Knecht = typeof knechte.$inferSelect
export type NewKnecht = typeof knechte.$inferInsert

export const knechtNotes = sqliteTable('knecht_notes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteKnecht removes the rows.
  knechtId: integer('knecht_id')
    .notNull()
    .references(() => knechte.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  // The turn in which an agent wrote it, null once a person did. Session and project can be gone by now.
  origin: text('origin', { enum: NOTE_ORIGINS }),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  sessionId: integer('session_id').references(() => sessions.id, { onDelete: 'set null' }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [index('knecht_notes_knecht_id_idx').on(table.knechtId)])

export type KnechtNote = typeof knechtNotes.$inferSelect

export const projectNotes = sqliteTable('project_notes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteProjectCascade removes the rows.
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  // The turn in which an agent wrote it, null once a person did. The session can be gone by now.
  origin: text('origin', { enum: NOTE_ORIGINS }),
  sessionId: integer('session_id').references(() => sessions.id, { onDelete: 'set null' }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [index('project_notes_project_id_idx').on(table.projectId)])

export const settings = sqliteTable('settings', {
  id: integer('id').primaryKey(),

  idleStopMinutes: integer('idle_stop_minutes').notNull().default(120),
  previewRetentionDays: integer('preview_retention_days').notNull().default(7),
  archiveRetentionDays: integer('archive_retention_days').notNull().default(30),
  // Both null until someone sets them: derived from the host's memory (server/utils/capacity.ts).
  maxConcurrentRuns: integer('max_concurrent_runs'),
  maxRunningPreviews: integer('max_running_previews'),

  previewAccess: text('preview_access', { enum: PREVIEW_ACCESS }).notNull().default('login'),
  shareLinkHours: integer('share_link_hours'),

  securityMinSeverity: text('security_min_severity', { enum: ALERT_SEVERITIES }).notNull().default('high'),
  securityNpm: integer('security_npm', { mode: 'boolean' }).notNull().default(false),

  aiProvider: text('ai_provider').notNull().default('opencode'),
  aiRegion: text('ai_region', { enum: ['eu', 'us'] }).notNull().default('eu'),
  aiKeyEnc: text('ai_key_enc'),
  // Stored bare (no provider prefix). Both cleared on a provider switch: a stored
  // mismatch used to block saving the new provider's key.
  aiModel: text('ai_model').default('claude-opus-5-5'),
  aiSubtaskModel: text('ai_subtask_model').default('claude-sonnet-5'),

  // Only read by data migration 0014, which moves it into the global AGENTS.md. A SQL migration
  // would drop it before that runs, so the column goes in a later release.
  agentInstructions: text('agent_instructions').notNull().default(''),

  workflowsSeeded: integer('workflows_seeded', { mode: 'boolean' }).notNull().default(false),

  sshTarget: text('ssh_target'),

  autoUpdateCron: text('auto_update_cron').notNull().default(''),
  autoUpdateTimezone: text('auto_update_timezone').notNull().default(''),
  prereleaseUpdates: integer('prerelease_updates', { mode: 'boolean' }).notNull().default(false),
})

export type Settings = typeof settings.$inferSelect

export const agentConfig = sqliteTable('agent_config', {
  id: integer('id').primaryKey(),
  source: text('source', { enum: AGENT_CONFIG_SOURCES }).notNull().default('knecht'),
  repo: text('repo'),
  branch: text('branch'),
  dir: text('dir').notNull().default(''),
  revision: text('revision'),
  error: text('error'),
})

export type AgentConfigRow = typeof agentConfig.$inferSelect

export const agentConfigFiles = sqliteTable('agent_config_files', {
  path: text('path').primaryKey(),
  content: blob('content', { mode: 'buffer' }).notNull(),
})

// Null fields inherit Settings → Agent, except under an own provider, which inherits nothing.
// Kept off the projects table so the key cannot leak through a route that returns a project row.
export const projectAiSettings = sqliteTable('project_ai_settings', {
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteProject removes the row.
  projectId: integer('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  aiProvider: text('ai_provider'),
  aiRegion: text('ai_region', { enum: ['eu', 'us'] }),
  aiKeyEnc: text('ai_key_enc'),
  aiModel: text('ai_model'),
  aiSubtaskModel: text('ai_subtask_model'),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type ProjectAiSettings = typeof projectAiSettings.$inferSelect

// The last security plan of a project, so a restart does not make the next visit plan from scratch.
export const securityPlans = sqliteTable('security_plans', {
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteProjectCascade removes the row.
  projectId: integer('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  // The repo, default branch and lockfile and manifest SHAs the plan was made from.
  key: text('key').notNull(),
  plan: text('plan', { mode: 'json' }).$type<ProjectPlan>().notNull(),
  plannedAt: integer('planned_at', { mode: 'timestamp' }).notNull(),
})

export interface McpHeader {
  name: string
  // Null for a secret header, whose value sits in secretsEnc under the header name.
  value: string | null
}

// projectId null = global, active in every project; a project server of the same name replaces it.
export const mcpServers = sqliteTable('mcp_servers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // PRAGMA foreign_keys is off, so the cascade is declarative; deleteProjectCascade removes the rows.
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  catalogId: text('catalog_id'),
  // Only set for a custom server: a catalog server follows the catalog's URL.
  url: text('url'),
  auth: text('auth', { enum: MCP_AUTH_MODES }).notNull().default('none'),
  headers: text('headers', { mode: 'json' }).$type<McpHeader[]>().notNull().default(sql`'[]'`),
  secretsEnc: text('secrets_enc', { mode: 'json' }).$type<Record<string, string>>().notNull().default(sql`'{}'`),
  oauthEnc: text('oauth_enc'),
  connectedBy: text('connected_by'),
  connectedAt: integer('connected_at', { mode: 'timestamp' }),
  authError: text('auth_error'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  // SQLite treats NULLs as distinct, so a plain index would allow two globals of one name.
  uniqueIndex('mcp_servers_name_idx').on(sql`coalesce(${table.projectId}, 0)`, table.name),
])

export type McpServer = typeof mcpServers.$inferSelect

export const mcpServerProjectOff = sqliteTable('mcp_server_project_off', {
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  serverId: integer('server_id')
    .notNull()
    .references(() => mcpServers.id, { onDelete: 'cascade' }),
}, table => [
  primaryKey({ columns: [table.projectId, table.serverId] }),
])

export const dataMigrations = sqliteTable('data_migrations', {
  name: text('name').primaryKey(),
  appliedAt: integer('applied_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export const triggers = sqliteTable('triggers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  source: text('source', { enum: TRIGGER_SOURCES }).notNull(),
  // Set exactly for `tracker` triggers; a `git` trigger follows the provider of its projects.
  integration: text('integration', { enum: TRACKER_IDS }),
  // PRAGMA foreign_keys is off, so the cascade is declarative; the delete route removes triggers.
  workflowId: integer('workflow_id')
    .notNull()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  projectIds: text('project_ids', { mode: 'json' })
    .$type<number[]>()
    .notNull()
    .default(sql`'[]'`),

  cron: text('cron'),
  nextFireAt: integer('next_fire_at', { mode: 'timestamp' }),

  config: text('config', { mode: 'json' })
    .$type<StoredTriggerConfig>()
    .notNull()
    .default(sql`'{}'`),
  // The base of the sessions it creates; null is the project's default branch.
  branch: text('branch'),

  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  lastFiredAt: integer('last_fired_at', { mode: 'timestamp' }),
  firedCount: integer('fired_count').notNull().default(0),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type TriggerRow = typeof triggers.$inferSelect
// The source decides what the config holds, which the row type of the table cannot say.
export type Trigger = {
  [S in TriggerSource]: Omit<TriggerRow, 'source' | 'config'> & { source: S, config: S extends 'schedule' | 'manual' ? ScheduleTriggerConfig : TriggerConfig }
}[TriggerSource]
export type FormTrigger = Extract<Trigger, { config: TriggerConfig }>
export type NewTrigger = typeof triggers.$inferInsert

export const githubApp = sqliteTable('github_app', {
  id: integer('id').primaryKey(),

  appId: text('app_id').notNull(),
  slug: text('slug'),
  htmlUrl: text('html_url'),
  clientId: text('client_id').notNull(),

  clientSecretEnc: text('client_secret_enc').notNull(),
  privateKeyEnc: text('private_key_enc').notNull(),
  webhookSecretEnc: text('webhook_secret_enc'),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type GithubAppRow = typeof githubApp.$inferSelect
export type NewGithubAppRow = typeof githubApp.$inferInsert

export const integrationConnections = sqliteTable('integration_connections', {
  integration: text('integration', { enum: INTEGRATION_IDS }).primaryKey(),

  config: text('config', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  // Field key to ciphertext: every secret is encrypted on its own.
  secretsEnc: text('secrets_enc', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  accountName: text('account_name'),
  accountId: text('account_id'),
  webhookSecretEnc: text('webhook_secret_enc'),
  // These tools show no delivery log, so the settings page reports what arrived here.
  lastDeliveryAt: integer('last_delivery_at', { mode: 'timestamp' }),
  lastDeliverySummary: text('last_delivery_summary'),
  lastRejectedAt: integer('last_rejected_at', { mode: 'timestamp' }),
  lastRejectedReason: text('last_rejected_reason', { enum: ['signature', 'empty-body', 'no-project'] }),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

// Usernames are case-insensitive, so `login` is always stored lowercased.
export const members = sqliteTable('members', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  login: text('login').notNull().unique(),

  name: text('name'),
  nameIsOwn: integer('name_is_own', { mode: 'boolean' }).notNull().default(false),
  avatarUrl: text('avatar_url'),
  // An uploaded picture as a data URL; avatar_url then points to the route that serves it.
  avatarImage: text('avatar_image'),
  passwordHash: text('password_hash'),
  // Sessions carry the version they started with; a password change bumps it to end the others.
  sessionVersion: integer('session_version').notNull().default(0),

  isOwner: integer('is_owner', { mode: 'boolean' }).notNull().default(false),
  invitedBy: text('invited_by'),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type Member = typeof members.$inferSelect
export type NewMember = typeof members.$inferInsert

// `subject` is the provider's user id, null until the first login with this identity.
// Only a verified identity attributes the provider's mentions to the member.
export const memberIdentities = sqliteTable('member_identities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  memberId: integer('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  provider: text('provider', { enum: REPO_PROVIDERS }).notNull(),
  subject: text('subject'),
  username: text('username').notNull(),
  verified: integer('verified', { mode: 'boolean' }).notNull().default(false),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, t => [
  uniqueIndex('member_identities_member_provider_idx').on(t.memberId, t.provider),
  uniqueIndex('member_identities_subject_idx').on(t.provider, t.subject),
  uniqueIndex('member_identities_username_idx').on(t.provider, t.username),
])

export type MemberIdentity = typeof memberIdentities.$inferSelect

export const invites = sqliteTable('invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tokenHash: text('token_hash').notNull().unique(),
  createdBy: text('created_by'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export type Invite = typeof invites.$inferSelect

export const passwordResets = sqliteTable('password_resets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  memberId: integer('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export const toolCalls = sqliteTable('tool_calls', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // null = the system; otherwise the member's login.
  actor: text('actor'),
  channel: text('channel', { enum: ['dashboard', 'mcp', 'daemon'] }).notNull(),
  tool: text('tool').notNull(),
  input: text('input', { mode: 'json' }).$type<unknown>(),
  error: text('error'),
  durationMs: integer('duration_ms').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  index('tool_calls_created_at_idx').on(table.createdAt),
])
