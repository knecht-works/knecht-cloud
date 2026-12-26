// node session.mjs <owner/repo> [--life] [--db-base] [--hours=<n>] [--no-ai] [--keep] [--boot-only]
// One session through everything a user and the agent do with it. Every line says ok or FAIL.
import { readFileSync } from 'node:fs'
import { api, ensureProject, page, sleep, startRun, terminal, waitFor, waitForDbBase } from './client.mjs'

const [repo, ...flags] = process.argv.slice(2)
const has = flag => flags.includes(`--${flag}`)
const config = JSON.parse(readFileSync(new URL('./projects.json', import.meta.url)))[repo] ?? {}
let failed = false
async function check(name, work) {
  const start = Date.now()
  let result
  try {
    result = await work()
  }
  catch (e) {
    result = e
  }
  const bad = result === false || result instanceof Error
  failed ||= bad
  console.log(`${bad ? 'FAIL' : 'ok  '} ${repo.split('/')[1]} ${name} ${((Date.now() - start) / 1000).toFixed(1)}s ${typeof result === 'string' ? result : bad && result ? String(result.message).slice(0, 1500) : ''}`)
  return bad ? null : result
}

const project = await ensureProject(repo, config)
const steps = ['  - type: ddev-start', ...(has('no-ai') ? [] : ['  - type: ai\n    id: look\n    prompt: "Look at the start page of the preview."'])]
const run = await startRun(project.id, steps)
const sid = run.sessionId
const state = () => api(`/api/runs/${run.id}`)
const settled = want => waitFor(`environment ${want}`, 240, async () => {
  const r = await state()
  return r.envState === want && !r.envTransition
})
console.log(`     ${repo} session ${sid}`)

await check('boot and agent', async () => {
  const r = await waitFor('run', 400, async () => {
    const r = await state()
    return !['queued', 'running'].includes(r.status) && r
  })
  if (r.status !== 'success') {
    console.log(readFileSync(`${process.env.KNECHT_DATA_DIR}/logs/${run.id}.log`, 'utf8').slice(-2500))
    process.exit(1)
  }
  const list = await api(`/api/runs/${run.id}/steps`)
  return (list.steps ?? list).map(s => `${s.type}=${(new Date(s.finishedAt) - new Date(s.startedAt)) / 1000}s`).join(' ')
})
const skipped = /Boot commands skipped/.test(readFileSync(`${process.env.KNECHT_DATA_DIR}/logs/${run.id}.log`, 'utf8'))
console.log(`     boot commands ${skipped ? 'skipped' : 'ran'}`)
if (has('boot-only')) process.exit(failed ? 1 : 0)

const preview = async () => {
  const { status, body } = await page(sid)
  if (status !== 200) throw new Error(`status ${status} ${body.replace(/<(script|style)[^]*?<\/\1>|<[^>]+>|\s+/g, ' ').slice(0, 400)}`)
  return `${body.length} characters`
}
const hasDb = await terminal(run.id, 'db', 'echo t=$((40+2))', /t=42/)
if (!hasDb) console.log('     no database container')
const database = marker => terminal(run.id, 'db', `psql -c "${marker}" 2>/dev/null || mysql -udb -pdb db -N -e "${marker}"`, /box-(kept)/)

async function use() {
  await check('preview', preview)
  await check('terminal', () => terminal(run.id, 'web', 'echo t=$((40+2))', /t=42/))
  if (hasDb) await check('database', () => database('create table if not exists box_test (x varchar(20)); insert into box_test values (concat(\'box-\', \'kept\')); select x from box_test'))
  await check('editor', async () => {
    await api(`/api/runs/${run.id}/ide`, 'POST', {})
    const { status } = await page(`ide--${sid}`)
    return [200, 302].includes(status)
  })
  if (!has('no-ai')) await check('agent follow-up', async () => {
    const followup = await api(`/api/runs/${run.id}/followups`, 'POST', { prompt: 'Look again.' })
    return waitFor('follow-up', 90, async () => {
      const { status } = (await api(`/api/sessions/${sid}/transcript`)).followups.find(f => f.id === followup.id)
      if (status === 'failed') throw new Error('follow-up failed')
      return status === 'success'
    })
  })
}
await use()

async function wake() {
  await api(`/api/runs/${run.id}/start`, 'POST', {})
  await settled('up')
  return preview()
}
async function restart() {
  await check('stop', async () => {
    await api(`/api/runs/${run.id}/stop`, 'POST', {})
    return settled('stopped')
  })
  await check('start again', wake)
  if (hasDb) await check('database after the start', () => database('select x from box_test'))
}

const hours = Number(flags.find(f => f.startsWith('--hours='))?.slice(8) ?? 0)
const until = Date.now() + hours * 3600e3
for (let round = 1; Date.now() < until; round++) {
  console.log(`     round ${round} ${new Date().toISOString()}`)
  await sleep(120e3)
  await use()
  if (round % 10 === 0) await restart()
}

if (has('life')) {
  await restart()
  await check('archive', async () => {
    await api(`/api/runs/${run.id}/stop`, 'POST', {})
    await settled('stopped')
    await api(`/api/runs/${run.id}/archive`, 'POST', {})
    return settled('archived')
  })
  await check('restore', wake)
  if (hasDb) await check('database after the restore', () => database('select x from box_test'))
}
if (has('db-base')) await check('database of the session becomes the project base', async () => {
  const before = (await api(`/api/projects/${project.id}`)).dbBase?.builtAt
  await api(`/api/sessions/${sid}/db-base`, 'POST', {})
  await waitForDbBase(project.id)
  return (await api(`/api/projects/${project.id}`)).dbBase.builtAt !== before
})
if (!has('keep')) await check('delete', async () => {
  await api(`/api/sessions/${sid}`, 'DELETE')
  await sleep(1000)
})
process.exit(failed ? 1 : 0)
