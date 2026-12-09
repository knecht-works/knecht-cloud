// A minimal ACP agent for tests: spoken to over stdio exactly like opencode acp.
// Prompt text drives its behaviour so tests can script a turn from the outside.
import { writeFileSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'

const KNOWN_SESSION = 'ses_stub_known'
const REFUSING_SESSION = 'ses_stub_refusing'
const KNOWN_SESSION_MODEL = 'anthropic/claude-sonnet-4-5'
let counter = 0
let cancelHanging = () => {}
let currentModel = KNOWN_SESSION_MODEL

const modelOption = () => ({ id: 'model', configId: 'model', name: 'Model', type: 'select', currentValue: currentModel, options: [] })

agent({ name: 'stub' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
  }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: `ses_stub_${++counter}` }))
  .onRequest(methods.agent.session.load, ({ params }) => {
    // Each turn is a new process, so a session an earlier one created counts as known too.
    if (params.sessionId !== KNOWN_SESSION && params.sessionId !== REFUSING_SESSION && !/^ses_stub_\d+$/.test(params.sessionId)) throw new Error(`unknown session ${params.sessionId}`)
    currentModel = KNOWN_SESSION_MODEL
    return { configOptions: [modelOption()] }
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    if (params.configId !== 'model') throw new Error(`unknown option ${params.configId}`)
    currentModel = params.value
    return { configOptions: [modelOption()] }
  })
  .onNotification(methods.agent.session.cancel, () => cancelHanging())
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const { sessionId } = params
    if (sessionId === REFUSING_SESSION) return { stopReason: 'refusal' }
    const text = params.prompt.map(p => p.type === 'text' ? p.text : '').join('')
    const update = u => client.notify(methods.client.session.update, { sessionId, update: u })

    if (text.includes('ASK_PERMISSION')) {
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { toolCallId: 'perm' },
        options: [
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        ],
      })
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `permission: ${answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'cancelled'}` } })
      return { stopReason: 'end_turn' }
    }

    await update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read AGENTS.md', kind: 'read', status: 'in_progress' })
    await update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { output: 'secret file contents', metadata: { truncated: false } } })

    if (text.includes('HANG')) {
      await new Promise((resolve) => {
        cancelHanging = resolve
      })
      return { stopReason: 'cancelled' }
    }
    if (text.includes('EXIT')) process.exit(3)
    if (text.includes('REFUSE')) return { stopReason: 'refusal' }
    if (text.includes('OUT_OF_TOKENS')) return { stopReason: 'max_tokens' }
    if (text.includes('WHICH_MODEL')) {
      await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm0', content: { type: 'text', text: `model: ${currentModel}` } })
      return { stopReason: 'end_turn' }
    }
    if (text.includes('ECHO_PROMPT')) {
      await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm0', content: { type: 'text', text } })
      return { stopReason: 'end_turn' }
    }
    if (text.includes('SAW_NOTES')) {
      await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm0', content: { type: 'text', text: `notes: ${text.includes('Since your last turn') ? 'yes' : 'no'}` } })
      return { stopReason: 'end_turn' }
    }
    if (text.includes('PREVIEW_REQUEST')) {
      await update({ sessionUpdate: 'tool_call', toolCallId: 't7', title: 'knecht-preview "check the footer"', kind: 'execute', status: 'completed', rawInput: { command: 'knecht-preview "check the footer"' } })
    }
    if (text.includes('READ_PATH')) {
      await update({ sessionUpdate: 'tool_call', toolCallId: 't8', title: 'README.md', kind: 'read', status: 'completed', locations: [{ path: '/var/www/html/README.md' }] })
    }
    if (text.includes('SILENT_COMMAND')) {
      await update({ sessionUpdate: 'tool_call', toolCallId: 't10', title: 'shell', kind: 'execute', status: 'pending', rawInput: {} })
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 't10', title: 'git add -A', status: 'completed', rawInput: { command: 'git add -A' }, rawOutput: { metadata: { status: 'completed', truncated: false, exit: 0 } } })
      await update({ sessionUpdate: 'tool_call', toolCallId: 't11', title: 'echo hi', kind: 'execute', status: 'completed', rawInput: { command: 'echo hi' }, content: [{ type: 'content', content: { type: 'text', text: 'hi\n' } }], rawOutput: { metadata: { exit: 0 } } })
    }
    if (text.includes('MCP_CODE')) {
      await update({ sessionUpdate: 'tool_call', toolCallId: 't12', title: 'execute', kind: 'other', status: 'completed', rawInput: { code: 'await tools["knecht-browser"].browser_navigate({url}); const s = await tools["knecht-browser"].browser_take_screenshot({}); return tools.context7[\'resolve-library-id\']({query: "bun"})' } })
      await update({ sessionUpdate: 'tool_call', toolCallId: 't13', title: 'execute', kind: 'other', status: 'completed', rawInput: { code: 'return (await search({query: "browser"})).items' } })
    }
    if (text.includes('BIG_OUTPUT')) {
      await update({ sessionUpdate: 'tool_call', toolCallId: 't9', title: 'cat big.log', kind: 'execute', status: 'completed', rawOutput: 'x'.repeat(10_000) })
    }

    // Knecht's output contract names the file; the prompt supplies what to put in it.
    const out = /WRITE_OUTPUT (.+)$/m.exec(text)
    const file = /to the file `([^`]+)`/.exec(text)
    if (out && file) writeFileSync(file[1], out[1])

    await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Thinking about it.' } })
    await update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'npm test', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } })
    await update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed', content: [{ type: 'diff', path: 'package.json', oldText: 'a', newText: 'b' }] })
    await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'Hello from ' } })
    await update({ sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: `stub (${text.includes('LOADED') ? 'loaded' : 'fresh'})` } })
    await update({ sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: 0.05, currency: 'USD' } })
    return { stopReason: 'end_turn' }
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
