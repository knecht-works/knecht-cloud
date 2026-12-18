import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MockLanguageModelV4 } from 'ai/test'
import { defineTool } from '#server/tools/registry'
import { getStepLogTool } from '#server/tools/runs'

let model: MockLanguageModelV4
vi.mock('#server/utils/llm', () => ({ languageModel: async () => model }))

const { defineAiFeature, runAiFeature } = await import('#server/utils/ai-feature')

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}
const toolCall = (toolName: string, input: unknown) => ({
  content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
})
const answer = (output: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(output) }],
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage,
  warnings: [],
})

const feature = defineAiFeature({
  id: 'test',
  model: 'fast',
  instructions: 'Find the cause.',
  tools: [getStepLogTool],
  output: z.object({ cause: z.string() }),
  maxSteps: 3,
})

describe('runAiFeature', () => {
  it('takes the tools away on the last step so the model has to answer', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const call = toolCall('get_step_log', { runId: 0, stepId: 0 })
    model = new MockLanguageModelV4({ doGenerate: [call, call, answer({ cause: 'unknown' })] })

    await runAiFeature(feature, 'x', { actor: { kind: 'system' }, channel: 'daemon' })

    expect(model.doGenerateCalls.map(c => c.toolChoice?.type)).toEqual(['auto', 'auto', 'none'])
  })

  it('refuses a feature that offers a writing tool', () => {
    const writer = defineTool({ name: 'delete_run', description: '', scope: 'runs:write', input: z.object({}), run: () => null })
    expect(() => defineAiFeature({ ...feature, tools: [writer] })).toThrow('may not use delete_run')
  })
})
