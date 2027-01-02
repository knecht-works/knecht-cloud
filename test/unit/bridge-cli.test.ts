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
  'knecht-ask': { args: ['env', '--suggest', AWKWARD, 'STRIPE_KEY', AWKWARD], json: { op: 'ask-env', key: 'STRIPE_KEY', reason: AWKWARD, suggested: AWKWARD } },
  'knecht-project-memory': { args: ['edit', '[12]', AWKWARD], json: { op: 'memory-edit', id: 12, text: AWKWARD } },
  'knecht-subagent-memory': { args: ['edit', AWKWARD, '[12]', AWKWARD], json: { op: 'memory-edit', knecht: AWKWARD, id: 12, text: AWKWARD } },
  'knecht-setup': { args: ['check', '--without-dev-server', '--empty-database'], json: { op: 'setup-check', withoutDevServer: true, emptyDatabase: true } },
}

describe('bridge CLIs', () => {
  // opencode shows the agent both streams, but in `knecht-logs web -n -300 | grep error` grep
  // swallows stdout, and an empty result reads as "no errors".
  it.each([
    ['knecht-preview', ['check the footer']],
    ['knecht-logs', ['web', '-n', '-300']],
    ['knecht-ask', ['env', 'STRIPE_KEY']],
    ['knecht-ask', ['env', 'STRIPE_KEY', 'the checkout needs it', '--suggest']],
    ['knecht-ask', ['env', 'STRIPE_KEY', '--value', 'abc', 'the checkout needs it']],
    ['knecht-ask', []],
    ['knecht-setup', ['check', 'now']],
    ['knecht-project-memory', []],
    ['knecht-project-memory', ['list', 'reviewer']],
    ['knecht-project-memory', ['add']],
    ['knecht-project-memory', ['edit', 'The tests need a database', 'The tests need a preview']],
    ['knecht-project-memory', ['delete']],
    ['knecht-subagent-memory', ['list']],
    ['knecht-subagent-memory', ['add', 'reviewer']],
    ['knecht-subagent-memory', ['edit', 'reviewer', 'Customers use Safari 15', 'Customers use Safari 16']],
    ['knecht-subagent-memory', ['delete', 'reviewer']],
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

  // Without this, `knecht-reply --help` posts "--help" on the ticket.
  it.each(Object.keys(POSTS).flatMap(name => [[name, ['--help']], [name, [POSTS[name]!.args[0]!, '--help']]] as const))('%s prints its help for %j and posts nothing', async (name, args) => {
    const { received, result } = await post(name, [...args], { env: { KNECHT_OBJECT: '' } })
    expect(received).toEqual([])
    expect(result).toMatchObject({ exitCode: 0, stderr: '' })
    expect(result.stdout).toContain(`usage: ${name}`)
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
    [['env', '--suggest', 'abc', 'APP_SECRET', 'the shop needs it']],
    [['env', 'APP_SECRET', '--suggest', 'abc', 'the shop needs it']],
    [['env', 'APP_SECRET', 'the shop needs it', '--suggest', 'abc']],
  ])('knecht-ask takes the suggested value out of %j, never into the text', async (args) => {
    const { received } = await post('knecht-ask', args)
    expect(received.map(r => r.json)).toEqual([{ op: 'ask-env', key: 'APP_SECRET', reason: 'the shop needs it', suggested: 'abc' }])
  })

  it('knecht-ask can suggest an empty value, which is not the same as none', async () => {
    const empty = await post('knecht-ask', ['env', 'TABLE_PREFIX', 'the tables have no prefix', '--suggest', ''])
    const none = await post('knecht-ask', ['env', 'TABLE_PREFIX', 'the tables have no prefix'], { env: { suggested: 'inherited' } })
    expect([...empty.received, ...none.received].map(r => (r.json as { suggested?: string }).suggested)).toEqual(['', undefined])
  })

  it.each(['knecht-git', 'knecht-preview', 'knecht-logs', 'knecht-ask', 'knecht-project-memory', 'knecht-subagent-memory', 'knecht-setup'])('%s works in a session without a ticket', async (name) => {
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
