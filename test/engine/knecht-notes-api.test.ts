import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import type { KnechtNote } from '#server/db/schema'

vi.mock('#server/utils/owner', async () => {
  const { createError } = await import('h3')
  return {
    requireOwner: async () => {
      throw createError({ statusCode: 403 })
    },
  }
})

const list = (await import('#server/api/knechte/[id]/notes/index.get')).default
const create = (await import('#server/api/knechte/[id]/notes/index.post')).default
const patch = (await import('#server/api/knechte/[id]/notes/[noteId].patch')).default
const remove = (await import('#server/api/knechte/[id]/notes/[noteId].delete')).default
const { db, schema } = await import('#server/db')
const { createKnecht, deleteKnecht, requireKnecht, updateKnecht } = await import('#server/stores/knechte')
const { knechtAgentFiles } = await import('#server/utils/knechte')
const { knechtUses, patchKnecht } = await import('#server/utils/knecht-uses')

let knechtId: number
const at = (knecht: number, note: number) => ({ route: '/:id/:noteId', path: `/${knecht}/${note}` })
const add = (text: unknown, knecht = knechtId) => callRoute(create, { route: '/:id', path: `/${knecht}`, body: { text } })
const edit = (note: number, text: string, knecht = knechtId) => callRoute(patch, { method: 'PATCH', ...at(knecht, note), body: { text } })
const destroy = (note: number, knecht = knechtId) => callRoute(remove, { method: 'DELETE', ...at(knecht, note) })
const notes = async (knecht = knechtId) => (await callRoute(list, { method: 'GET', route: '/:id', path: `/${knecht}` })).json as KnechtNote[]
const texts = async (knecht = knechtId) => (await notes(knecht)).map(n => n.text)
const added = async (text: string, knecht = knechtId) => ((await add(text, knecht)).json as KnechtNote).id
const agentFile = (name = 'reviewer') => knechtAgentFiles()[`agents/${name}.md`]!

beforeEach(() => {
  db.delete(schema.knechte).run()
  db.delete(schema.knechtNotes).run()
  knechtId = createKnecht({ name: 'reviewer', description: 'Reviews changes', instructions: 'Read the diff first.' }).id
})

describe('the memory of a Knecht', () => {
  it('can be changed by a member who is not an owner', async () => {
    const kept = await added('Customers use Safari 15')
    const dropped = await added('Nobody reads this')
    expect((await edit(kept, 'Customers use Safari 16')).status).toBe(200)
    expect((await destroy(dropped)).status).toBe(200)
    expect(await notes()).toMatchObject([{ id: kept, text: 'Customers use Safari 16' }])
  })

  it('reaches the Knecht as one line per note, and no other Knecht', async () => {
    const other = createKnecht({ name: 'auditor', description: 'Audits', instructions: 'Audit.' }).id
    const before = agentFile('auditor')
    await add('Customers use\n\n  Safari 15 ')
    await add('# Not a heading')
    expect(agentFile()).toMatch(/Read the diff first\.\n[^]*\n- Customers use Safari 15\n- # Not a heading\n$/)
    expect(agentFile('auditor')).toBe(before)
    expect(await notes(other)).toEqual([])
  })

  it('refuses notes that are empty or longer than 300 characters', async () => {
    for (const text of ['', ' \n ', 'x'.repeat(301), 7, undefined]) expect((await add(text)).status, String(text)).toBe(400)
    const id = await added('x'.repeat(300))
    expect((await edit(id, '')).status).toBe(400)
    expect(await texts()).toEqual(['x'.repeat(300)])
  })

  it('takes no more when it is full, but notes can still get shorter', async () => {
    let id = 0
    let status = 200
    while (status === 200) {
      const res = await add('ü'.repeat(300))
      status = res.status
      if (status === 200) id = (res.json as KnechtNote).id
      else expect((res.json as { statusMessage: string }).statusMessage).toMatch(/full/)
    }
    expect(status).toBe(400)
    expect(Buffer.byteLength(agentFile())).toBeLessThan(17 * 1024)
    expect((await edit(id, 'short')).status).toBe(200)
    expect((await edit(id, 'x'.repeat(300))).status).toBe(200)
  })

  it('is only reachable through its own Knecht', async () => {
    const other = createKnecht({ name: 'auditor', description: 'Audits', instructions: 'Audit.' }).id
    const id = await added('Mine')
    expect((await edit(id, 'Changed', other)).status).toBe(404)
    expect((await destroy(id, other)).status).toBe(404)
    expect((await add('Nobody', 999_999)).status).toBe(404)
    expect(await texts()).toEqual(['Mine'])
  })

  it('goes away with its Knecht', async () => {
    const other = createKnecht({ name: 'auditor', description: 'Audits', instructions: 'Audit.' }).id
    await add('Mine')
    await add('Theirs', other)
    deleteKnecht(knechtId)
    expect(db.select().from(schema.knechtNotes).all()).toMatchObject([{ text: 'Theirs' }])
  })

  it('counts as a prompt that calls another Knecht and follows its new name', async () => {
    const other = createKnecht({ name: 'auditor', description: 'Audits', instructions: 'Audit.' }).id
    await add('Ask @auditor about logins')
    await add('Nothing to see')
    expect(knechtUses()[other]).toMatchObject([{ kind: 'knecht', name: '@reviewer' }])
    updateKnecht(knechtId, { instructions: 'Hand logins to @auditor.' })
    expect(knechtUses()[other]).toHaveLength(1)
    patchKnecht(other, { name: 'inspector' }, { updateCalls: true })
    expect(await texts()).toEqual(['Ask @inspector about logins', 'Nothing to see'])
    expect(requireKnecht(knechtId).instructions).toBe('Hand logins to @inspector.')
  })

  it('refuses a new name that one of its notes has no room for, and changes nothing', async () => {
    const other = createKnecht({ name: 'qa', description: 'Tests', instructions: 'Test.' }).id
    const long = `Ask @qa ${'x'.repeat(290)}`
    await add('Ask @qa about logins')
    await add(long)
    expect(() => patchKnecht(other, { name: 'quality-assurance' }, { updateCalls: true })).toThrow(/^name: .*@reviewer/)
    expect(await texts()).toEqual(['Ask @qa about logins', long])
    expect(knechtUses()[other]).toHaveLength(1)
    patchKnecht(other, { name: 'quality-assurance' })
    expect(await texts()).toEqual(['Ask @qa about logins', long])
  })
})
