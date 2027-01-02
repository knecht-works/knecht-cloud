import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { db, schema } from '#server/db/index'
import { createKnecht } from '#server/stores/knechte'
import { prependAgentConfigRules } from '#server/utils/agent-config'
import { DEFAULT_KNECHTE } from '#server/utils/default-knechte'
import { knechtNameConflict } from '#server/utils/knechte'
import { writeRunLogFile } from '#server/utils/run-logs'
import { SECURITY_WORKFLOW_NAME } from '#server/utils/security'
import { createSecurityWorkflow } from '#server/utils/security-trigger'
import { projectMemoryDir } from '#server/utils/storage'
import { stripLegacyModelPrefix } from '#shared/utils/ai'
import { TRACKER_IDS } from '#shared/utils/integrations'
import { noteText } from '#shared/utils/memory'
import type { TriggerCondition } from '#shared/utils/trigger-form'
import { deriveStepId, ensureStepIds, flattenSteps, renameStepReferences } from '#shared/utils/workflow'

// Append-only: entries are tracked by name, never rename or remove a released one.
const MIGRATIONS: { name: string, run: () => void }[] = [
  { name: '0001_step_id_slugs', run: stepIdSlugs },
  { name: '0002_bare_ai_step_models', run: bareAiStepModels },
  { name: '0003_cancelled_step_rows', run: cancelledStepRows },
  { name: '0004_followup_reply_items', run: followupReplyItems },
  { name: '0005_trigger_event_configs', run: triggerEventConfigs },
  { name: '0006_trigger_conditions', run: triggerConditions },
  { name: '0007_trigger_event_values', run: triggerEventValues },
  { name: '0008_redetect_frameworks', run: redetectFrameworks },
  { name: '0009_trigger_roles', run: triggerRoles },
  { name: '0010_single_event_triggers', run: singleEventTriggers },
  { name: '0011_fold_step_prompts', run: foldStepPrompts },
  { name: '0012_run_log_files', run: runLogFiles },
  { name: '0013_security_workflow', run: securityWorkflow },
  { name: '0014_instructions_to_agents_md', run: instructionsToAgentsMd },
  { name: '0015_encrypt_env_vars', run: encryptEnvVars },
  { name: '0016_project_notes', run: projectNotes },
  { name: '0017_default_knechte', run: defaultKnechte },
]

export function runDataMigrations(): void {
  const applied = new Set(
    db.select({ name: schema.dataMigrations.name }).from(schema.dataMigrations).all().map(r => r.name),
  )
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.name)) continue
    migration.run()
    db.insert(schema.dataMigrations).values({ name: migration.name }).run()
  }
}

function defaultKnechte(): void {
  for (const knecht of DEFAULT_KNECHTE) {
    if (!knechtNameConflict(knecht.name)) createKnecht(knecht)
  }
}

// The project memory was files that the agent wrote. They stay on disk.
// Nothing is dropped for its length: the agent or a person shortens what is over the limits.
function projectNotes(): void {
  const { projectId } = schema.projectNotes
  for (const { id } of db.select({ id: schema.projects.id }).from(schema.projects).all()) {
    // An interrupted migration runs again.
    if (db.select({ projectId }).from(schema.projectNotes).where(eq(projectId, id)).get()) continue
    const notes = notesInFiles(projectMemoryDir(id))
    if (notes.length) db.insert(schema.projectNotes).values(notes.map(({ text }) => ({ projectId: id, text }))).run()
  }
}

function notesInFiles(dir: string): { text: string }[] {
  let names: string[]
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith('.md')).map(f => f.name)
  }
  catch {
    return []
  }
  const topics = names.filter(name => name !== 'MEMORY.md').sort()
  const index = names.filter(name => name === 'MEMORY.md')
  const notes: { text: string }[] = []
  for (const line of [...index, ...topics].flatMap(name => readFileSync(join(dir, name), 'utf8').split('\n'))) {
    const note = { text: noteText(line).replace(/^[-*+] /, '') }
    const isNote = /[\p{L}\p{N}]/u.test(note.text) && !/^#+ /.test(note.text) && !topics.some(name => note.text.includes(name))
    if (isNote && !notes.some(n => n.text === note.text)) notes.push(note)
  }
  return notes
}

// Only rows still in plain text, so an interrupted migration goes on where it stopped.
function encryptEnvVars(): void {
  const { id, envVars } = schema.projects
  for (const project of db.select({ id, envVars }).from(schema.projects).where(sql`${envVars} like '[_%' and ${envVars} <> '[]'`).all()) {
    if (project.envVars) db.update(schema.projects).set({ envVars: project.envVars }).where(eq(id, project.id)).run()
  }
  // Free pages and the write-ahead log still hold the old text.
  try {
    db.run(sql`VACUUM`)
    db.get(sql`PRAGMA wal_checkpoint(TRUNCATE)`)
  }
  catch (e) {
    console.warn('[data-migrations] the env variables are encrypted, but the database file could not be rewritten and may still hold old copies:', e)
  }
}

// The instance's Instructions field became the global opencode config's AGENTS.md.
function instructionsToAgentsMd(): void {
  const text = db.select({ text: schema.settings.agentInstructions }).from(schema.settings).get()?.text.trim()
  if (!text) return
  prependAgentConfigRules(text)
  db.update(schema.settings).set({ agentInstructions: '' }).run()
}

// Installs that already automate security updates, or created the workflow by hand, keep theirs.
function securityWorkflow(): void {
  const hasTrigger = db.select({ id: schema.triggers.id }).from(schema.triggers).where(eq(schema.triggers.source, 'security')).get()
  const hasWorkflow = db.select({ id: schema.workflows.id }).from(schema.workflows).where(eq(schema.workflows.name, SECURITY_WORKFLOW_NAME)).get()
  if (!hasTrigger && !hasWorkflow) createSecurityWorkflow()
}

// Export each run's log to disk before clearing the column so an interrupted migration resumes cleanly.
function runLogFiles(): void {
  const rows = db.select({ id: schema.runs.id, envState: schema.sessions.envState })
    .from(schema.runs)
    .leftJoin(schema.sessions, eq(schema.runs.sessionId, schema.sessions.id))
    .where(sql`length(${schema.runs.log}) > 0`)
    .all()
  for (const { id, envState } of rows) {
    const row = db.select({ log: schema.runs.log }).from(schema.runs).where(eq(schema.runs.id, id)).get()
    if (!row?.log) continue
    writeRunLogFile(id, row.log, { compress: envState === 'archived' })
    db.update(schema.runs).set({ log: '' }).where(eq(schema.runs.id, id)).run()
  }
}

// The ai step's separate "Step prompt" is gone; its text joins the prompt so nothing a workflow relied on is lost.
function foldStepPrompts(): void {
  for (const row of db.select().from(schema.workflows).all()) {
    let changed = false
    for (const step of flattenSteps(row.steps)) {
      if (step.type !== 'ai' || !('system' in step)) continue
      const { system } = step as { system?: string }
      if (system?.trim()) step.prompt = `${system.trim()}\n\n${step.prompt}`
      delete (step as { system?: string }).system
      changed = true
    }
    if (changed) {
      db.update(schema.workflows).set({ steps: row.steps }).where(eq(schema.workflows.name, row.name)).run()
    }
  }
}

function bareAiStepModels(): void {
  for (const row of db.select().from(schema.workflows).all()) {
    let changed = false
    for (const step of flattenSteps(row.steps)) {
      if (step.type !== 'ai' || !step.model) continue
      const bare = stripLegacyModelPrefix(step.model)
      if (bare === step.model) continue
      step.model = bare
      changed = true
    }
    if (changed) {
      db.update(schema.workflows).set({ steps: row.steps }).where(eq(schema.workflows.name, row.name)).run()
    }
  }
}

function stepIdSlugs(): void {
  for (const row of db.select().from(schema.workflows).all()) {
    const steps = ensureStepIds(row.steps)
    const flat = flattenSteps(steps)
    const taken = new Set(flat.map(s => s.id!))
    let changed = steps !== row.steps
    for (const step of flat) {
      if (!/^s\d+$/.test(step.id!)) continue
      taken.delete(step.id!)
      const id = deriveStepId(step.label || step.type, taken)
      renameStepReferences(steps, step.id!, id)
      step.id = id
      taken.add(id)
      changed = true
    }
    if (changed) {
      db.update(schema.workflows).set({ steps }).where(eq(schema.workflows.name, row.name)).run()
    }
  }
}

function followupReplyItems(): void {
  const followups = new Map(db.select({ id: schema.followups.id, sessionId: schema.followups.sessionId }).from(schema.followups).all().map(f => [f.id, f]))
  const steps = db.select({ stepId: schema.runSteps.stepId, outputs: schema.runSteps.outputs })
    .from(schema.runSteps)
    .where(eq(schema.runSteps.origin, 'followup'))
    .all()
  for (const step of steps) {
    const followup = followups.get(Number(step.stepId.replace('followup-', '')))
    const text = step.outputs?.text
    if (!followup || typeof text !== 'string' || !text.trim()) continue
    db.insert(schema.agentItems).values({ sessionId: followup.sessionId, followupId: followup.id, seq: 0, type: 'message', text }).run()
  }
}

function cancelledStepRows(): void {
  db.update(schema.runSteps)
    .set({ status: 'cancelled', error: null })
    .where(and(eq(schema.runSteps.status, 'failed'), eq(schema.runSteps.error, 'Cancelled')))
    .run()
}

interface SingleValueEvent { type: string, value?: string }
interface FilterTriggerConfig { kind: string, on: SingleValueEvent[], filters: Record<string, string[]> }
interface LegacyGithubConfig { event?: string, branches?: string[], issueActions?: string[], issueLabel?: string | null }
interface LegacyJiraConfig { event?: string, label?: string, status?: string, statusCategory?: string, issueType?: string }

// A null ddevEnv makes backfillFrameworks resolve the project again on its next load.
function redetectFrameworks(): void {
  db.update(schema.projects).set({ ddevEnv: null }).run()
}

function fromLegacyGithub(c: LegacyGithubConfig): FilterTriggerConfig {
  if (c.event === 'issues') {
    const on = (c.issueActions ?? ['opened']).map(a => (a === 'labeled' ? { type: 'labeled', value: c.issueLabel ?? '' } : { type: a }))
    return { kind: 'issue', on, filters: {} }
  }
  return {
    kind: 'pull_request',
    on: [{ type: 'opened' }, { type: 'pushed' }],
    filters: c.branches?.length ? { base: c.branches } : {},
  }
}

function fromLegacyJira(c: LegacyJiraConfig): FilterTriggerConfig {
  const on = c.event === 'labeled'
    ? { type: 'labeled', value: c.label ?? '' }
    : c.event === 'transitioned'
      ? { type: 'status', value: c.statusCategory ? `category:${c.statusCategory}` : c.status ?? '' }
      : { type: c.event ?? 'created' }
  return { kind: 'issue', on: [on], filters: c.issueType ? { issueType: [c.issueType] } : {} }
}

// The trigger migrations read and write configs from before TriggerConfig, so they see the column untyped.
const legacyTriggers = sqliteTable('triggers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  source: text('source').notNull(),
  integration: text('integration'),
  workflowId: integer('workflow_id').notNull(),
  projectIds: text('project_ids', { mode: 'json' }).$type<number[]>().notNull(),
  active: integer('active', { mode: 'boolean' }).notNull(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
})

function triggerEventConfigs(): void {
  for (const row of db.select().from(legacyTriggers).all()) {
    if (row.source === 'schedule' || Array.isArray(row.config.on)) continue
    const config = row.source === 'github' ? fromLegacyGithub(row.config) : fromLegacyJira(row.config)
    db.update(legacyTriggers).set({ config: { ...config } }).where(eq(legacyTriggers.id, row.id)).run()
  }
}

function triggerConditions(): void {
  for (const row of db.select().from(legacyTriggers).all()) {
    if (row.source === 'schedule' || Array.isArray(row.config.conditions)) continue
    const { filters = {}, ...config } = row.config as Partial<FilterTriggerConfig>
    const group = Object.entries(filters).map(([key, values]): TriggerCondition => (
      key === 'authorNot' ? { field: 'author', op: 'is-not', values } : { field: key, op: 'is', values }
    ))
    db.update(legacyTriggers).set({ config: { ...config, conditions: group.length ? [group] : [] } }).where(eq(legacyTriggers.id, row.id)).run()
  }
}

function triggerEventValues(): void {
  for (const row of db.select().from(legacyTriggers).all()) {
    const on = row.config.on as SingleValueEvent[] | undefined
    if (row.source === 'schedule' || !on?.some(e => e.value !== undefined)) continue
    const events = on.map(({ value, ...e }) => (value === undefined ? e : { ...e, values: [value] }))
    db.update(legacyTriggers).set({ config: { ...row.config, on: events } }).where(eq(legacyTriggers.id, row.id)).run()
  }
}

function triggerRoles(): void {
  db.update(schema.triggers).set({ source: 'git' }).where(eq(schema.triggers.source, 'github' as never)).run()
  for (const id of TRACKER_IDS) {
    db.update(schema.triggers).set({ source: 'tracker', integration: id }).where(eq(schema.triggers.source, id as never)).run()
  }
}

interface LegacyEvent { type: string, values?: string[] }
interface LegacyCondition { field: string, op: 'is' | 'is-not', values: string[] }

// The tracker's word for a status: the old status event type and condition field.
const LEGACY_STATUS_KEYS: Record<string, string> = { jira: 'status', plane: 'state', linear: 'status' }

// `unsupported`: a status condition the new shape cannot express, so the trigger must not fire any more.
function singleEventConfig(kind: string | undefined, event: LegacyEvent, group: LegacyCondition[], statusKey: string | undefined) {
  const status = statusKey ? group.filter(c => c.field === statusKey) : []
  const conditions = group.filter(c => !status.includes(c))
  let unsupported = status.some(c => c.op === 'is-not')
  const required = status.filter(c => c.op === 'is').map(c => c.values)
  let scope = required.length ? required.reduce((a, b) => a.filter(v => b.includes(v))) : undefined
  const entered = !!statusKey && event.type === statusKey
  if (entered) {
    const target = event.values ?? []
    const both = scope ? target.filter(v => scope!.includes(v)) : target
    scope = both.length ? both : target
  }
  else if (scope && !scope.length) {
    unsupported = true
  }
  const config = {
    kind,
    event: entered ? { type: 'entered' } : event,
    conditions,
    ...(scope?.length ? { scope: { values: scope } } : {}),
  }
  return { config, unsupported }
}

// One event and one list of conditions per trigger: a trigger with several events or condition
// groups becomes one trigger per combination. Runs keep pointing at the original trigger.
function singleEventTriggers(): void {
  for (const row of db.select().from(legacyTriggers).all()) {
    const { kind, on, conditions } = row.config as { kind?: string, on?: LegacyEvent[], conditions?: LegacyCondition[][] }
    if (row.source === 'schedule' || !Array.isArray(on)) continue
    const statusKey = row.integration ? LEGACY_STATUS_KEYS[row.integration] : undefined
    const groups = conditions?.length ? conditions : [[]]
    const splits = on.flatMap(event => groups.map(group => singleEventConfig(kind, event, group, statusKey)))
    splits.forEach(({ config, unsupported }, i) => {
      const active = row.active && !unsupported
      const id = i === 0
        ? db.update(legacyTriggers).set({ config, active }).where(eq(legacyTriggers.id, row.id)).returning().get()!.id
        : db.insert(legacyTriggers).values({
          source: row.source,
          integration: row.integration,
          workflowId: row.workflowId,
          projectIds: row.projectIds,
          active,
          config,
        }).returning().get().id
      if (unsupported) console.warn(`[data-migrations] trigger ${id} (from trigger ${row.id}) had a status condition that can no longer be expressed and was deactivated`)
    })
  }
}
