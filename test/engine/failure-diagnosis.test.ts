import { beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { appendRunLog, failQueuedRun, retryEndedRun, runLogBytes } from '#server/stores/runs'
import { createRunStep, updateRunStep } from '#server/stores/run-steps'
import { httpAction } from '#server/workflows/actions/http'
import type { Step } from '#shared/utils/workflow'
import { bareRuntime } from '../helpers/action-rt'
import { withServer } from '../helpers/http-server'
import { makeProject, makeRun, getRun } from '../helpers/db'

const generateText = vi.fn()
vi.mock('ai', async importOriginal => ({ ...await importOriginal<typeof import('ai')>(), generateText: (...args: unknown[]) => generateText(...args) }))
vi.mock('#server/utils/llm', () => ({ languageModel: async () => ({}) }))
vi.mock('#server/utils/settings', () => ({ getSettings: () => ({ aiKeyEnc: 'enc', aiModel: 'm' }) }))

const { diagnoseRunFailure } = await import('#server/daemon/failure-diagnosis')

function answer(output: { summary: string, stepIds: number[] }) {
  return { output, steps: [], totalUsage: {} }
}

function failedRun() {
  const run = makeRun(makeProject(), [], { status: 'failed', workflow: 'CI', finishedAt: new Date(Date.now() - 5_000) })
  const ok = createRunStep({ runId: run.id, stepIndex: 0, stepId: 'install', type: 'bash', status: 'success', logStart: 0 })
  appendRunLog(run.id, 'installed\n')
  const bad = createRunStep({ runId: run.id, stepIndex: 1, stepId: 'test', type: 'bash', status: 'failed', error: 'exit code 1', logStart: 10 })
  appendRunLog(run.id, 'FAIL foo.test.ts\n')
  return { run, ok, bad }
}

describe('diagnoseRunFailure', () => {
  beforeEach(() => {
    generateText.mockReset()
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  it('reads the run through audited system tool calls and stores the summary with step links', async () => {
    const { run, bad } = failedRun()
    generateText.mockImplementation(async ({ prompt, tools }: { prompt: string, tools: object }) => {
      expect(getRun(run.id).failureDiagnosis).toEqual({ state: 'pending' })
      expect(prompt).toContain('FAIL foo.test.ts')
      expect(Object.keys(tools)).toContain('get_session_logs')
      return answer({ summary: '  A test fails.  ', stepIds: [bad, 999] })
    })
    await diagnoseRunFailure(run.id)
    expect(getRun(run.id).failureDiagnosis).toEqual({ state: 'done', summary: 'A test fails.', steps: [{ id: bad, stepId: 'test', label: 'test' }] })
    const calls = db.select().from(schema.toolCalls).where(eq(schema.toolCalls.channel, 'daemon')).all()
      .filter(c => (c.input as { runId?: number }).runId === run.id)
    expect(calls.map(c => [c.tool, c.actor])).toEqual([['get_run', null], ['get_step_log', null]])
  })

  describe('of a failed http step', () => {
    const SECRET = 'hunter2'

    // Everything the provider gets: the prompt and what each tool answers.
    async function sentToProvider(params: { url: string, headers?: string }): Promise<string> {
      const step: Extract<Step, { type: 'http' }> = { type: 'http', id: 'call', method: 'GET', ...params }
      const run = makeRun(makeProject(), [], { status: 'failed', finishedAt: new Date() })
      const stepId = createRunStep({ runId: run.id, stepIndex: 0, stepId: 'call', type: 'http', params, logStart: runLogBytes(run.id) })
      const error = await httpAction.run(step, { ...bareRuntime(), log: text => appendRunLog(run.id, text) }).then(() => null, (e: Error) => e.message)
      updateRunStep(stepId, { status: 'failed', error })
      appendRunLog(run.id, `\n✗ ${error}\n`)

      let sent = ''
      generateText.mockImplementation(async ({ prompt, tools }: { prompt: string, tools: Record<string, { execute: (input: object) => Promise<unknown> }> }) => {
        const input = { runId: run.id, stepId, maxChars: 24_000, maxBytes: 24_000 }
        const answers = await Promise.all(['get_run', 'get_step_log', 'get_run_log'].map(name => tools[name]!.execute(input)))
        sent = prompt + JSON.stringify(answers)
        return answer({ summary: 'x', stepIds: [] })
      })
      await diagnoseRunFailure(run.id)
      expect(sent).toContain(error)
      return sent
    }

    it('names the address and the status, but no secret of the request', async () => {
      await withServer({
        'GET /items': (_req, res) => {
          res.statusCode = 401
          res.end('denied')
        },
      }, async (origin) => {
        const sent = await sentToProvider({ url: `${origin}/items?token=${SECRET}`, headers: `Authorization: Bearer ${SECRET}` })
        expect(sent).toContain(`HTTP 401 from ${origin}/items?token=***`)
        expect(sent).not.toContain(SECRET)
      })
    })

    it.each([
      ['a URL with credentials', { url: `https://user:${SECRET}@api.test/items` }],
      ['a URL that cannot be parsed', { url: `http://api.test:99999/?token=${SECRET}` }],
      ['a header value that cannot be sent', { url: 'http://api.test/', headers: `Authorization: ${SECRET}\0` }],
    ])('keeps the secret out of the reason fetch gives for refusing %s', async (_, params) => {
      expect(await sentToProvider(params)).not.toContain(SECRET)
    })
  })

  it('drops a diagnosis that arrives after the run was retried', async () => {
    const { run } = failedRun()
    generateText.mockImplementation(async () => {
      retryEndedRun(run.id)
      return answer({ summary: 'stale', stepIds: [] })
    })
    await diagnoseRunFailure(run.id)
    expect(getRun(run.id).failureDiagnosis).toBeNull()
  })

  it('keeps a later attempt\'s diagnosis when the earlier one fails late', async () => {
    const { run } = failedRun()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let releaseFirst!: () => void
    generateText.mockImplementationOnce(() => new Promise((_, reject) => {
      releaseFirst = () => reject(new Error('timeout'))
    }))
    const first = diagnoseRunFailure(run.id)
    await vi.waitFor(() => expect(releaseFirst).toBeDefined())
    retryEndedRun(run.id)
    failQueuedRun(run.id)
    generateText.mockResolvedValueOnce(answer({ summary: 'second', stepIds: [] }))
    await diagnoseRunFailure(run.id)
    releaseFirst()
    await first
    expect(getRun(run.id).failureDiagnosis).toMatchObject({ state: 'done', summary: 'second' })
  })
})
