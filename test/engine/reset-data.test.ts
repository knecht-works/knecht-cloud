import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execa } from 'execa'
import { getTableColumns, getTableName, is, sql } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { describe, expect, it } from 'vitest'
import { db, schema } from '#server/db'
import { appendRunLog } from '#server/stores/runs'
import { runLogPath } from '#server/utils/run-logs'
import { dataDir, projectsDir } from '#server/utils/storage'
import { makeProject, makeRun, makeSession } from '../helpers/db'

const count = (table: SQLiteTable) => db.get<{ n: number }>(sql`SELECT count(*) AS n FROM ${table}`).n

// Every table whose rows belong to a project, a session, a run or a workflow.
const OWNED = Object.values(schema)
  .filter(t => is(t, SQLiteTable))
  .filter(t => ['projectId', 'sessionId', 'runId', 'workflowId'].some(key => key in getTableColumns(t)))

// Stands in for docker and ddev, so the script reaches no daemon, and notes what it was asked to do.
function stubCommands(): { bin: string, calls: () => string[] } {
  const bin = mkdtempSync(join(tmpdir(), 'knecht-stubs-'))
  const log = join(bin, 'calls.log')
  writeFileSync(log, '')
  for (const name of ['docker', 'ddev']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return { bin, calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) }
}

function reset(args: string[], bin: string, input = '') {
  return execa('npm', ['run', '--silent', 'data:reset', '--', ...args], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { PATH: `${bin}:${process.env.PATH}`, DOCKER_HOST: 'unix:///nonexistent.sock' },
    input,
    reject: false,
  })
}

function seed() {
  const project = makeProject()
  // A second run in the session, so its environment cannot be found under a run id by coincidence.
  const { id: sessionId } = makeSession(project)
  makeRun(project, [], { status: 'success', sessionId })
  const run = makeRun(project, [], { status: 'success', sessionId })
  appendRunLog(run.id, 'log\n')
  const workflow = db.insert(schema.workflows).values({ name: 'mine', steps: [] }).returning().get()
  db.insert(schema.triggers).values({ source: 'schedule', cron: '0 9 * * *', workflowId: workflow.id, projectIds: [project.id] }).run()
  db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'x', type: 'bash', status: 'success' }).run()
  const followup = db.insert(schema.followups).values({ sessionId, runId: run.id, prompt: 'again', origin: 'dashboard', status: 'success' }).returning().get()
  db.insert(schema.agentItems).values({ sessionId, followupId: followup.id, seq: 0, type: 'message', text: 'done' }).run()
  db.insert(schema.sessionObjects).values({ sessionId, projectId: project.id, integration: 'linear', kind: 'issue', key: 'ENG-1' }).run()
  db.insert(schema.projectLinks).values({ projectId: project.id, integration: 'linear', externalKey: 'ENG' }).run()
  db.insert(schema.projectAiSettings).values({ projectId: project.id }).run()
  const global = db.insert(schema.mcpServers).values({ name: 'global' }).returning().get()
  db.insert(schema.mcpServers).values({ name: 'own', projectId: project.id }).run()
  db.insert(schema.mcpServerProjectOff).values({ projectId: project.id, serverId: global.id }).run()
  db.insert(schema.securityPlans).values({ projectId: project.id, key: 'k', plan: {} as never, plannedAt: new Date() }).run()
  db.insert(schema.members).values({ login: 'tester' }).run()
  const knecht = db.insert(schema.knechte).values({ name: 'reviewer', description: 'Reviews', instructions: '' }).returning().get()
  db.insert(schema.knechtNotes).values({ knechtId: knecht.id, text: 'Learned here', origin: 'dashboard', projectId: project.id, sessionId }).run()
  db.insert(schema.projectNotes).values({ projectId: project.id, text: 'Learned here', origin: 'dashboard', sessionId }).run()
  const paths = [
    join(projectsDir(), `run-${sessionId}`),
    join(dataDir(), 'archives', `run-${sessionId}`),
    join(dataDir(), 'attachments', String(followup.id)),
    ...['dumps', 'shared', 'memory'].map(dir => join(dataDir(), dir, String(project.id))),
  ]
  for (const path of paths) mkdirSync(path, { recursive: true })
  return { project, sessionId, runId: run.id, paths: [...paths, runLogPath(run.id)] }
}

describe('npm run data:reset', () => {
  it('leaves the setup and the starter workflows, and nothing of the projects', async () => {
    const { sessionId, runId, paths } = seed()
    const filled = OWNED.filter(t => count(t) > 0).map(getTableName)
    expect(filled.sort(), 'seed() fills every table that belongs to a project').toEqual(OWNED.map(getTableName).sort())
    for (const path of paths) expect(existsSync(path), path).toBe(true)
    const { bin, calls } = stubCommands()

    const refused = await reset([], bin, 'n\n')
    expect(refused.exitCode).toBe(1)
    expect(count(schema.projects)).toBe(1)
    expect(calls()).toEqual([])

    const result = await reset(['-y'], bin)
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)

    expect(count(schema.projects)).toBe(0)
    const left = OWNED.filter(t => count(t) > 0).map(getTableName)
    expect(left.sort()).toEqual(['knecht_notes', 'mcp_servers'])
    expect(db.select().from(schema.knechtNotes).all()).toMatchObject([{ text: 'Learned here', projectId: null, sessionId: null }])
    expect(db.select().from(schema.mcpServers).all().map(s => s.name)).toEqual(['global'])
    expect(db.select().from(schema.workflows).all().map(w => w.name).sort()).toEqual(['Security updates', 'boot-and-preview', 'demo-pr'])
    expect(count(schema.members)).toBe(1)
    for (const path of paths) expect(existsSync(path), path).toBe(false)

    // Only this instance's session: the ids of another checkout on the same daemon stay out of it.
    const named = new Set(calls().flatMap(c => c.match(/knecht-run-\d+/g) ?? []))
    expect([...named]).toEqual([`knecht-run-${sessionId}`])
    expect(calls().filter(c => c.includes('prune'))).toEqual([])
    expect(sessionId).not.toBe(runId)
  })
})
