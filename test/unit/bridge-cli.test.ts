import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'
import { withServer } from '../helpers/http-server'

const SANDBOX = resolve(import.meta.dirname, '../../sandbox')

// The sandbox mounts the shared lib at /usr/local/lib; here it comes from the repo.
function cli(name: string, args: string[], { env = {}, input = '' }: { env?: Record<string, string | undefined>, input?: string } = {}) {
  const script = readFileSync(`${SANDBOX}/${name}`, 'utf8').replace('/usr/local/lib/knecht-bridge-lib', `${SANDBOX}/knecht-bridge-lib`)
  return execa('bash', ['-c', script, name, ...args], {
    reject: false,
    input,
    env: { KNECHT_BRIDGE_URL: 'http://127.0.0.1:9', KNECHT_BRIDGE_TOKEN: 'token', KNECHT_RUN_ID: '1', KNECHT_OBJECT: 'GH-1', ...env },
  })
}

// Runs the CLI against a real server and returns what arrived there with what the CLI made of the answer.
async function post(name: string, args: string[], { status = 200, answer = 'ok', ...options }: { status?: number, answer?: string, env?: Record<string, string | undefined>, input?: string } = {}) {
  const received: { body: string, token: unknown, run: unknown }[] = []
  let result!: Awaited<ReturnType<typeof cli>>
  await withServer({
    'POST /bridge': (req, res, body) => {
      received.push({ body, token: req.headers['x-knecht-token'], run: req.headers['x-knecht-run-id'] })
      res.statusCode = status
      res.end(answer)
    },
  }, async (origin) => {
    result = await cli(name, args, { ...options, env: { KNECHT_BRIDGE_URL: `${origin}/bridge`, ...options.env } })
  })
  return { received: received.map(({ body, ...rest }) => ({ json: JSON.parse(body) as unknown, ...rest })), result }
}

const AWKWARD = '- "first" point\n--second \'point\' with $HOME, `id`, \\n and \u00fc'

const POSTS: Record<string, { args: string[], json: Record<string, unknown> }> = {
  'knecht-git': { args: ['open-pr', '-t', AWKWARD, '-b', AWKWARD], json: { op: 'open-pr', title: AWKWARD, body: AWKWARD } },
  'knecht-reply': { args: ['--on', AWKWARD, AWKWARD], json: { op: 'comment', newThread: false, body: AWKWARD, on: AWKWARD } },
  'knecht-label': { args: ['--on', AWKWARD, 'add', AWKWARD, '--eval', 'bug'], json: { op: 'label', add: [AWKWARD, '--eval', 'bug'], on: AWKWARD } },
  'knecht-status': { args: ['--on', AWKWARD, AWKWARD], json: { op: 'status', status: AWKWARD, on: AWKWARD } },
  'knecht-object': { args: [AWKWARD], json: { op: 'context', key: AWKWARD } },
  'knecht-preview': { args: ['start', AWKWARD], json: { op: 'preview', action: 'start', task: AWKWARD } },
  'knecht-logs': { args: ['--service', AWKWARD, '--lines', '08'], json: { op: 'logs', source: AWKWARD, lines: 8 } },
  'knecht-ask': { args: ['env', 'STRIPE_KEY', AWKWARD], json: { op: 'env', key: 'STRIPE_KEY', reason: AWKWARD } },
}

describe('bridge CLIs', () => {
  // opencode shows the agent both streams, but in `knecht-logs web -n -300 | grep error` grep
  // swallows stdout, and an empty result reads as "no errors".
  it.each([
    ['knecht-preview', ['check the footer']],
    ['knecht-logs', ['web', '-n', '-300']],
    ['knecht-ask', []],
    ['knecht-ask', ['which language?']],
    ['knecht-ask', ['env', 'STRIPE_KEY']],
    ['knecht-ask', ['env', '--suggest', 'value', 'APP_KEY']],
    ['knecht-ask', ['question', '--option', 'German']],
    ['knecht-ask', ['withdraw']],
    ['knecht-label', ['add']],
    ['knecht-reply', []],
    ['knecht-status', []],
    ['knecht-git', ['open-pr']],
  ])('%s prints its usage where a pipe cannot swallow it', async (name, args) => {
    const result = await cli(name, args)
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('usage:')
  })

  it('prints help that was asked for on stdout', async () => {
    const result = await cli('knecht-logs', ['--help'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('usage: knecht-logs')
  })

  it('has every CLI that talks to the bridge in the table below', () => {
    const talking = readdirSync(SANDBOX).filter(name =>
      name.startsWith('knecht-') && name !== 'knecht-bridge-lib' && readFileSync(`${SANDBOX}/${name}`, 'utf8').includes('bridge_post'))
    expect(talking.sort()).toEqual(Object.keys(POSTS).sort())
  })

  describe.each(Object.entries(POSTS))('%s', (name, { args, json }) => {
    it('posts text with a leading dash, quotes and newlines unchanged', async () => {
      const { received, result } = await post(name, args, { answer: 'done' })
      expect(result.stderr).toBe('')
      expect(received).toEqual([{ json, token: 'token', run: '1' }])
      expect(result.stdout).toBe('done')
      expect(result.exitCode).toBe(0)
    })

    it('prints a refusal where a pipe cannot swallow it', async () => {
      const { result } = await post(name, args, { status: 409, answer: 'not now' })
      expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: 'not now' })
    })
  })

  it.each([
    ['a value', ['env', '--suggest', AWKWARD, 'APP_KEY', AWKWARD], { op: 'env', key: 'APP_KEY', reason: AWKWARD, suggested: AWKWARD }],
    ['a question', ['question', AWKWARD], { op: 'question', text: AWKWARD, options: [], dump: false }],
    ['a choice', ['question', '--option', AWKWARD, '--option', 'No', AWKWARD], { op: 'question', text: AWKWARD, options: [AWKWARD, 'No'], dump: false }],
    ['a dump', ['dump', '--option', 'Create dump', AWKWARD], { op: 'question', text: AWKWARD, options: ['Create dump'], dump: true }],
    ['the database of the session', ['database', AWKWARD], { op: 'database', text: AWKWARD }],
    ['a dump of the repo', ['database', '--file', AWKWARD, AWKWARD], { op: 'database', text: AWKWARD, file: AWKWARD }],
    ['nothing any more', ['withdraw', 'APP_KEY'], { op: 'withdraw', key: 'APP_KEY' }],
  ])('asks for %s', async (_what, args, json) => {
    const { received } = await post('knecht-ask', args)
    expect(received.map(r => r.json)).toEqual([json])
  })

  it.each(['knecht-git', 'knecht-preview', 'knecht-logs', 'knecht-ask'])('%s works in a session without a ticket', async (name) => {
    const { received } = await post(name, POSTS[name]!.args, { env: { KNECHT_OBJECT: '' } })
    expect(received).toHaveLength(1)
  })

  it.each(['knecht-reply', 'knecht-label', 'knecht-status', 'knecht-object'])('%s says that a session without a ticket cannot use it', async (name) => {
    const { received, result } = await post(name, POSTS[name]!.args, { env: { KNECHT_OBJECT: '' } })
    expect(received).toEqual([])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('does not belong to a ticket')
  })

  describe('knecht-git credential', () => {
    const input = 'protocol=https\nhost=github.com\n'

    it('answers git in the format of a credential helper', async () => {
      const { received, result } = await post('knecht-git', ['credential', 'get'], { input, answer: 'ghs_abc' })
      expect(received.map(r => r.json)).toEqual([{ op: 'credential' }])
      expect(result).toMatchObject({ exitCode: 0, stdout: 'username=x-access-token\npassword=ghs_abc' })
    })

    it('hands git no password when Knecht refuses', async () => {
      const { result } = await post('knecht-git', ['credential', 'get'], { input, status: 403, answer: 'no access' })
      expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: 'no access' })
    })

    it.each([['get', 'protocol=https\nhost=gitlab.com\n'], ['store', input], ['erase', input]])('stays quiet for %s it has no answer to', async (action, description) => {
      const { received, result } = await post('knecht-git', ['credential', action], { input: description })
      expect(received).toEqual([])
      expect(result).toMatchObject({ exitCode: 0, stdout: '' })
    })
  })
})
