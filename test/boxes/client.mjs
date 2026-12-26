// A signed-in client for the test server (test-server.patch), run inside the Knecht container.
import { request } from 'node:http'

const base = process.env.KNECHT_BASE_URL
const { hostname, port } = new URL(base)
const login = await fetch(`${base}/_test/login?secret=${process.env.KNECHT_TEST_AUTH}`)
if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`)
const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function api(path, method = 'GET', body) {
  const raw = body instanceof Uint8Array
  const res = await fetch(base + path, {
    method,
    headers: { cookie, 'content-type': raw ? 'application/octet-stream' : 'application/json' },
    body: body === undefined || raw ? body : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text.slice(0, 300)}`)
  return res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text
}

export function page(host, path = '/', timeout = 60000) {
  return new Promise((resolve) => {
    const req = request({ hostname: '127.0.0.1', port, path, headers: { host: `${host}.preview.${hostname}:${port}`, accept: 'text/html', cookie } }, (res) => {
      let body = ''
      res.on('data', d => body += d)
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', e => resolve({ status: 0, body: String(e) }))
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
    req.end()
  })
}

export function terminal(runId, service, command, want) {
  return new Promise((resolve) => {
    let out = ''
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/runs/${runId}/terminal?service=${service}&cols=120&rows=30`, { headers: { cookie } })
    ws.binaryType = 'arraybuffer'
    const end = (result) => {
      ws.close()
      resolve(result)
    }
    ws.onmessage = (m) => {
      // Input sent before the shell's prompt is lost.
      if (!out) ws.send(JSON.stringify({ t: 'i', d: `${command}\n` }))
      out += Buffer.from(m.data).toString()
      if (want.test(out)) end(true)
    }
    setTimeout(() => end(false), 15000)
  })
}

export async function waitFor(what, seconds, check) {
  const until = Date.now() + seconds * 1000
  while (Date.now() < until) {
    const result = await check()
    if (result) return result
    await sleep(500)
  }
  throw new Error(`timed out: ${what}`)
}

export async function ensureProject(fullName, config) {
  const found = (await api('/api/projects')).find(p => p.fullName === fullName)
  if (found) return found
  const repo = (await api('/api/github/repos')).find(r => r.fullName === fullName)
  delete repo.description
  const project = await api('/api/projects', 'POST', repo)
  const { dump, ...settings } = config
  await api(`/api/projects/${project.id}`, 'PATCH', settings)
  if (dump) {
    const { readFileSync } = await import('node:fs')
    await api(`/api/projects/${project.id}/dump?name=seed.sql.gz`, 'POST', readFileSync(dump))
    await waitForDbBase(project.id)
  }
  return api(`/api/projects/${project.id}`)
}

export function waitForDbBase(projectId) {
  return waitFor('database base', 400, async () => {
    const p = await api(`/api/projects/${projectId}`)
    if (p.dbBuild?.state === 'failed') throw new Error(JSON.stringify(p.dbBuild))
    return p.dbBase && p.dbBuild?.state !== 'running'
  })
}

export async function startRun(projectId, steps) {
  const name = `boxes-${steps.length}`
  const source = `version: 1\nname: ${name}\ndescription: Box test\nsteps:\n${steps.join('\n')}\n`
  const workflow = (await api('/api/workflows')).find(w => w.name === name) ?? await api('/api/workflows/import', 'POST', { source })
  return api('/api/runs', 'POST', { projectId, workflowId: workflow.id })
}
