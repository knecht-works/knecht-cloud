import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun } from '../helpers/db'
import type { Knecht } from '#server/db/schema'

const list = (await import('#server/api/knechte/index.get')).default
const create = (await import('#server/api/knechte/index.post')).default
const patch = (await import('#server/api/knechte/[id].patch')).default
const remove = (await import('#server/api/knechte/[id].delete')).default
const { db, schema } = await import('#server/db')
const { prepareAgentConfig, replaceAgentConfig } = await import('#server/utils/agent-config')
const { sessionAgentCatalog } = await import('#server/utils/agent-catalog')
const { sessionCheckoutDir } = await import('#server/utils/storage')

const reviewer = { name: 'reviewer', description: 'Reviews changes', instructions: 'Read the diff first.', avatar: null }
const post = (body: object = {}) => callRoute(create, { body: { ...reviewer, ...body } })
const update = (id: number, body: object) => callRoute(patch, { method: 'PATCH', route: '/:id', path: `/${id}`, body })
const destroy = (id: number) => callRoute(remove, { method: 'DELETE', route: '/:id', path: `/${id}` })
const all = async () => (await callRoute(list, { method: 'GET' })).json as Knecht[]
const message = (res: { json: unknown }) => (res.json as { statusMessage: string }).statusMessage
const globalConfig = (files: Record<string, string>) =>
  replaceAgentConfig([...prepareAgentConfig(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]))])

beforeEach(() => {
  db.delete(schema.knechte).run()
  replaceAgentConfig([])
})

describe('Knechte API', () => {
  it('changes only the field it was sent', async () => {
    const { id } = (await post({ avatar: 'viking' })).json as Knecht
    expect((await update(id, { name: 'auditor' })).status).toBe(200)
    expect(await all()).toMatchObject([{ ...reviewer, id, name: 'auditor', avatar: 'viking' }])
  })

  it('creates a Knecht before it has instructions', async () => {
    const res = await callRoute(create, { body: { name: 'auditor', description: 'Checks' } })
    expect(res.json).toMatchObject({ name: 'auditor', instructions: '', avatar: null })
  })

  it('saves a Knecht under its own name again but not under the name of another', async () => {
    const { id } = (await post()).json as Knecht
    await post({ name: 'auditor' })
    expect((await update(id, { name: 'reviewer' })).status).toBe(200)
    const taken = await update(id, { name: 'auditor' })
    expect(taken.status).toBe(400)
    expect(message(taken)).toMatch(/^name: /)
  })

  it('refuses names that already belong to an agent', async () => {
    globalConfig({
      'agents/qa.md': '---\ndescription: QA\n---\nTest it.',
      'opencode.json': JSON.stringify({ agent: { planner: { description: 'Plans', mode: 'primary' } } }),
    })
    for (const name of ['build', 'explore', 'qa', 'planner']) {
      const res = await post({ name })
      expect(res.status, name).toBe(400)
      expect(message(res), name).toMatch(/^name: /)
    }
    expect(await all()).toEqual([])
  })

  it('refuses names that could not be a file name or a mention', async () => {
    for (const name of ['', '../x', 'a/b', 'Code Review', '-x', 'x'.repeat(33)]) {
      expect((await post({ name })).status, name).toBe(400)
    }
  })

  it('lets only one of two Knechte take a name at the same time', async () => {
    const statuses = (await Promise.all([post(), post(), post()])).map(res => res.status)
    expect(statuses.sort()).toEqual([200, 400, 400])
    expect(await all()).toHaveLength(1)
  })

  it('deletes a Knecht', async () => {
    const { id } = (await post()).json as Knecht
    expect((await destroy(id)).status).toBe(200)
    expect(await all()).toEqual([])
    expect((await destroy(id)).status).toBe(404)
  })
})

describe('the agents of a session', () => {
  const agentsOf = (sessionId: number) => sessionAgentCatalog(sessionId).agents

  it('include every Knecht, whatever its description contains', async () => {
    const { sessionId } = makeRun(makeProject(), [])
    const description = 'Reviews: "risky" changes # and\nmigrations --- ' + 'long '.repeat(40).trim()
    expect((await post({ description })).status).toBe(200)
    expect(agentsOf(sessionId)).toEqual([{ name: 'reviewer', description: description.replace('\n', ' '), source: 'knecht' }])
  })

  it('show the global agent in place of a Knecht with the same name, even one added later', async () => {
    const { sessionId } = makeRun(makeProject(), [])
    await post()
    globalConfig({ 'agents/reviewer.md': '---\ndescription: From the global config\n---\nReview.' })
    expect(agentsOf(sessionId)).toEqual([{ name: 'reviewer', description: 'From the global config', source: 'global' }])
    globalConfig({ 'opencode.json': JSON.stringify({ agent: { reviewer: { disable: true } } }) })
    expect(agentsOf(sessionId)).toEqual([])
  })

  it('show the project agent in place of a Knecht with the same name', async () => {
    const { sessionId } = makeRun(makeProject(), [])
    await post()
    const dir = join(sessionCheckoutDir(sessionId), '.opencode/agents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'reviewer.md'), '---\ndescription: From the project\n---\n')
    expect(agentsOf(sessionId)).toEqual([{ name: 'reviewer', description: 'From the project', source: 'project' }])
  })
})
