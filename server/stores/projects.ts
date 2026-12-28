import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db, schema, type Executor } from '#server/db'
import type { DbBuild, NewProject, Project } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import type { ProjectSetupState } from '#shared/utils/setup'
import type { RepoProvider } from '#shared/utils/integrations'
import { emitTopics } from '#server/utils/live'
import { deleteAgentItems } from '#server/stores/agent-items'
import { deleteFollowups } from '#server/stores/followups'
import { deleteProjectLinks } from '#server/stores/project-links'
import { deleteProjectAiSettings } from '#server/stores/project-ai-settings'
import { deleteSecurityPlan } from '#server/stores/security-plans'
import { deleteProjectMcpServers } from '#server/stores/mcp-servers'
import { deleteRunSteps } from '#server/stores/run-steps'
import { deleteProjectRuns, listProjectRunIds } from '#server/stores/runs'
import { deleteProjectSessions } from '#server/stores/sessions'
import { removeProjectFromTriggers } from '#server/stores/triggers'

type ProjectMeta = Partial<Pick<NewProject, 'framework' | 'frameworkVersion' | 'ddevEnv' | 'favicon'>>

export function getProject(id: number): Project | undefined {
  return db.select().from(schema.projects).where(eq(schema.projects.id, id)).get()
}

export function requireProject(id: number): Project {
  const project = getProject(id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'Project not found' })
  return project
}

export function getProjectByRepo(provider: RepoProvider, repoId: string): Project | undefined {
  return db.select().from(schema.projects)
    .where(and(eq(schema.projects.repoProvider, provider), eq(schema.projects.repoId, repoId)))
    .get()
}

export function listProjects(): Project[] {
  return db.select().from(schema.projects).orderBy(desc(schema.projects.createdAt)).all()
}

export function getProjects(ids: number[]): Project[] {
  return ids.length ? db.select().from(schema.projects).where(inArray(schema.projects.id, ids)).all() : []
}

export function projectChanged(id: number): void {
  emitTopics(liveTopics.projects, liveTopics.project(id))
}

export function createProject(values: NewProject): Project {
  const project = db.insert(schema.projects).values(values).returning().get()
  projectChanged(project.id)
  return project
}

export function updateProjectConfig(id: number, patch: Partial<NewProject>): Project | undefined {
  const project = db.update(schema.projects)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.projects.id, id))
    .returning()
    .get()
  projectChanged(id)
  return project
}

export function updateProjectSetup(id: number, patch: Partial<ProjectSetupState>): void {
  const { setup } = requireProject(id)
  if (setup) updateProjectConfig(id, { setup: { ...setup, ...patch } })
}

export function setupQuestions({ setup }: Pick<Project, 'setup'>, sessionId: number) {
  const questions = setup?.sessionId === sessionId ? setup.questions ?? [] : []
  return { open: questions.filter(q => q.answer === undefined), answered: questions.filter(q => q.answer !== undefined) }
}

// What the user said in this round is up to the agent. A saved database or value only needs the next boot.
export function hasUnheardAnswer(project: Pick<Project, 'setup'>, sessionId: number, round: number | null): boolean {
  return setupQuestions(project, sessionId).answered.some(q => q.askedIn === round && !q.databaseSaved)
}

export function setProjectDump(id: number, dbDumpPath: string | null): Project | undefined {
  return updateProjectConfig(id, { dbDumpPath, dbDumpSessionId: null, dbEmptyTables: null, dbImported: false })
}

type DbState = Pick<Partial<NewProject>, 'dbBuild' | 'dbBase' | 'dbDumpPath' | 'dbDumpSessionId' | 'dbEmptyTables'>

export function setProjectDbState(id: number, patch: DbState): Project | undefined {
  const project = db.update(schema.projects).set(patch).where(eq(schema.projects.id, id)).returning().get()
  projectChanged(id)
  return project
}

// False when a newer build, a cancel or a removed dump has replaced this one.
export function advanceProjectDbBuild(id: number, builder: string, patch: DbState): boolean {
  const updated = db.update(schema.projects)
    .set(patch)
    .where(and(eq(schema.projects.id, id), sql`json_extract(${schema.projects.dbBuild}, '$.builder') = ${builder}`))
    .returning({ id: schema.projects.id })
    .all()
  projectChanged(id)
  return updated.length > 0
}

export function listRunningDbBuilds(): { id: number, build: DbBuild & { state: 'running' } }[] {
  return listProjects().flatMap(p => p.dbBuild?.state === 'running' ? [{ id: p.id, build: p.dbBuild }] : [])
}

export function setProjectMeta(id: number, meta: ProjectMeta): void {
  db.update(schema.projects).set(meta).where(eq(schema.projects.id, id)).run()
  projectChanged(id)
}

export function clearStarterWorkflow(workflowId: number, tx: Executor = db): void {
  const cleared = tx.update(schema.projects)
    .set({ starterWorkflowId: null })
    .where(eq(schema.projects.starterWorkflowId, workflowId))
    .returning({ id: schema.projects.id })
    .all()
  for (const { id } of cleared) projectChanged(id)
}

// FKs are declarative only (PRAGMA foreign_keys is off), so every table is cleared explicitly.
export function deleteProjectCascade(id: number, sessionIds: number[]): void {
  db.transaction((tx) => {
    if (sessionIds.length) {
      deleteRunSteps(listProjectRunIds(id, tx), tx)
      deleteAgentItems({ sessionIds }, tx)
      deleteFollowups({ sessionIds }, tx)
      deleteProjectRuns(id, tx)
      deleteProjectSessions(id, tx)
    }
    removeProjectFromTriggers(id, tx)
    deleteProjectLinks(id, tx)
    deleteProjectAiSettings(id, tx)
    deleteSecurityPlan(id, tx)
    deleteProjectMcpServers(id, tx)
    tx.delete(schema.projects).where(eq(schema.projects.id, id)).run()
  })
  projectChanged(id)
}
