// node features.mjs <owner/repo>: a code session that later gets a preview, and a persistent folder.
import { readFileSync } from 'node:fs'
import { api, ensureProject, page, startRun, terminal, waitFor } from './client.mjs'

const repo = process.argv[2]
const project = await ensureProject(repo, JSON.parse(readFileSync(new URL('./projects.json', import.meta.url)))[repo] ?? {})
const sessions = []
let failed = false
const report = (good, text) => {
  failed ||= !good
  console.log(`${good ? 'ok  ' : 'FAIL'} ${text}`)
}
const finished = run => waitFor(`run ${run.id}`, 300, async () => {
  const r = await api(`/api/runs/${run.id}`)
  return !['queued', 'running'].includes(r.status) && r
})

// A stored zip with one file: folder.txt.
function zip(name, content) {
  const data = Buffer.from(content)
  const crc = Buffer.alloc(4)
  let c = -1
  for (const byte of data) {
    c ^= byte
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1))
  }
  crc.writeUInt32LE((c ^ -1) >>> 0)
  const u16 = n => Buffer.from([n & 255, n >> 8])
  const u32 = n => Buffer.concat([u16(n & 65535), u16(n >>> 16)])
  const meta = Buffer.concat([u16(10), u16(0), u16(0), u32(0), crc, u32(data.length), u32(data.length), u16(name.length), u16(0)])
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), meta, Buffer.from(name), data])
  const central = Buffer.concat([Buffer.from('PK\x01\x02'), u16(20), meta, u16(0), u16(0), u16(0), u32(0), u32(0), Buffer.from(name)])
  return Buffer.concat([local, central, Buffer.from('PK\x05\x06'), u32(0), u16(1), u16(1), u32(central.length), u32(local.length), u16(0)])
}

const code = await finished(await api(`/api/projects/${project.id}/sessions`, 'POST', { preview: false }))
sessions.push(code.sessionId)
report(code.status === 'success', `code session ${code.sessionId}`)
report(await terminal(code.id, 'web', 'echo t=$((40+2)); touch written-by-code', /t=42/), 'its terminal')
const followups = async () => (await api(`/api/sessions/${code.sessionId}/transcript`)).followups
const ask = async (runId, prompt) => {
  const { id } = await api(`/api/runs/${runId}/followups`, 'POST', { prompt })
  return waitFor('follow-up', 300, async () => {
    const mine = (await followups()).filter(f => f.id >= id)
    return mine.every(f => ['success', 'failed'].includes(f.status)) && mine.map(f => f.status).join(' ')
  })
}
report(await ask(code.id, 'Look around.') === 'success', 'its agent')
const upgraded = await finished(await api(`/api/sessions/${code.sessionId}/preview`, 'POST', {}))
report(upgraded.status === 'success' && (await page(code.sessionId)).status === 200, 'it gets a preview')
report(await terminal(upgraded.id, 'web', 'ls written-by-code && echo t=$((40+2))', /t=42/), 'and keeps its files')
for (const [action, kept] of [['restart', 1], ['rebuild', 0]]) {
  await terminal(upgraded.id, 'db', 'mysql -udb -pdb db -e "create table if not exists box_test (x int)"; echo t=$((40+2))', /t=42/)
  const turns = await ask(upgraded.id, `RUN(knecht-preview ${action})`)
  report(turns === 'success success' && (await page(code.sessionId)).status === 200, `the agent's ${action} of the preview (${turns})`)
  report(await terminal(upgraded.id, 'db', 'echo n=$(mysql -udb -pdb db -N -e "show tables like \'box_test\'" | wc -l)', new RegExp(`n=${kept}`)), kept ? 'keeps the database' : 'starts with a fresh database')
}

const { sharedFolders } = await api(`/api/projects/${project.id}`)
await api(`/api/projects/${project.id}`, 'PATCH', { sharedFolders: ['web/kept'] })
await api(`/api/projects/${project.id}/shared?path=web/kept`, 'POST', zip('folder.txt', 'from the persistent folder'))
const run = await finished(await startRun(project.id, ['  - type: ddev-start']))
sessions.push(run.sessionId)
report(await terminal(run.id, 'web', 'cat web/kept/folder.txt; touch web/kept/new && echo t=$((40+2))', /from the persistent folder[^]*t=42/), 'persistent folder: readable and writable')
await api(`/api/projects/${project.id}`, 'PATCH', { sharedFolders })
for (const id of sessions) await api(`/api/sessions/${id}`, 'DELETE')
process.exit(failed ? 1 : 0)
