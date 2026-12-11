import { describe, expect, it } from 'vitest'
import {
  agentModelRef,
  buildAgentRules,
  buildOpencodeConfig,
  MEMORY_INDEX_PATH,
  RULES_PATH,
} from '#server/utils/opencode-config'

const LIMITED = { limit: { context: 200_000, output: 32_000 } }

describe('buildOpencodeConfig', () => {
  it('emits the static instructions array and points the registry provider at the shared key env', () => {
    const config = buildOpencodeConfig({ provider: 'anthropic', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: null })
    expect(config).toEqual({
      $schema: 'https://opencode.ai/config.json',
      // Few entries: opencode adds a prompt-cache breakpoint per
      // file and Anthropic caps cache_control blocks at 4 per request.
      instructions: [RULES_PATH, MEMORY_INDEX_PATH],
      model: 'anthropic/claude-sonnet-4-5',
      permission: 'allow',
      websearch: { provider: 'random' },
      provider: { anthropic: { options: { apiKey: '{env:KNECHT_AI_KEY}' }, models: { 'claude-sonnet-4-5': {} } } },
    })
  })

  it('declares the main and subtask model at a registry provider, so one newer than the binary is still found', () => {
    const config = buildOpencodeConfig({ provider: 'opencode', region: 'eu', model: 'claude-sonnet-9', subtaskModel: 'opencode/claude-haiku-9' })
    expect(config.provider!.opencode!.models).toEqual({ 'claude-sonnet-9': {}, 'claude-haiku-9': {} })
  })

  it('puts the global config\'s permission rules after the allow-all, so they win', () => {
    const base = { provider: 'anthropic', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: null } as const
    const permission = buildOpencodeConfig({ ...base, permission: { bash: { 'git push *': 'deny' } } }).permission
    expect(Object.entries(permission as object)).toEqual([['*', 'allow'], ['bash', { 'git push *': 'deny' }]])
    expect(buildOpencodeConfig({ ...base, permission: 'deny' }).permission).toBe('deny')
  })

  it('adds the MCP servers only when there are any', () => {
    const base = { provider: 'anthropic', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: null } as const
    const server = { type: 'remote', url: 'https://mcp.example/mcp', headers: { Authorization: '{env:KNECHT_MCP_DOCS_0}' }, oauth: false, enabled: true } as const
    expect(buildOpencodeConfig({ ...base, mcp: {} }).mcp).toBeUndefined()
    expect(buildOpencodeConfig({ ...base, mcp: { docs: server } }).mcp).toEqual({ docs: server })
  })

  it('declares langdock as a custom provider with the region endpoint and env key', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'gpt-5.1', subtaskModel: null })
    expect(config.provider!.langdock).toEqual({
      npm: '@ai-sdk/openai',
      name: 'Langdock',
      options: {
        baseURL: 'https://api.langdock.com/openai/eu/v1',
        apiKey: '{env:KNECHT_AI_KEY}',
        setCacheKey: false,
      },
      models: { 'gpt-5.1': LIMITED },
    })
    expect(config.provider!['langdock-anthropic']).toBeUndefined()
  })

  it('routes a langdock Claude model to the Anthropic-compatible endpoint', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: null })
    expect(config.provider!['langdock-anthropic']).toEqual({
      npm: '@ai-sdk/anthropic',
      name: 'Langdock (Anthropic)',
      options: {
        baseURL: 'https://api.langdock.com/anthropic/eu/v1',
        apiKey: '{env:KNECHT_AI_KEY}',
      },
      models: { 'claude-sonnet-4-5': LIMITED },
    })
    expect(config.provider!.langdock).toBeUndefined()
  })

  it('splits mixed langdock models across both route blocks', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'gpt-5.1', subtaskModel: 'claude-haiku-4-5' })
    expect(config.provider!.langdock.models).toEqual({ 'gpt-5.1': LIMITED })
    expect(config.provider!['langdock-anthropic']!.models).toEqual({ 'claude-haiku-4-5': LIMITED })
    expect(config.small_model).toBe('langdock-anthropic/claude-haiku-4-5')
  })

  it('switches the endpoints with the region', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'us', model: 'gpt-4o', subtaskModel: 'claude-haiku-4-5' })
    expect(config.provider!.langdock.options.baseURL).toBe('https://api.langdock.com/openai/us/v1')
    expect(config.provider!['langdock-anthropic']!.options.baseURL).toBe('https://api.langdock.com/anthropic/us/v1')
  })

  it('registers a legacy-prefixed model under its bare name', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'anthropic/claude-sonnet-4-5', subtaskModel: null })
    expect(config.provider!['langdock-anthropic']!.models).toEqual({ 'claude-sonnet-4-5': LIMITED })
  })

  it('emits small_model prefixed with its route block and registers it at langdock', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: 'claude-haiku-4-5' })
    expect(config.small_model).toBe('langdock-anthropic/claude-haiku-4-5')
    expect(config.provider!['langdock-anthropic']!.models).toEqual({ 'claude-sonnet-4-5': LIMITED, 'claude-haiku-4-5': LIMITED })
  })

  it('emits small_model for registry providers and strips a legacy prefix from it', () => {
    const config = buildOpencodeConfig({ provider: 'anthropic', region: 'eu', model: 'claude-sonnet-4-5', subtaskModel: 'anthropic/claude-haiku-4-5' })
    expect(config.small_model).toBe('anthropic/claude-haiku-4-5')
  })

  it('dedupes the langdock models map when main and subtask model match', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'gpt-4o', subtaskModel: 'gpt-4o' })
    expect(config.provider!.langdock.models).toEqual({ 'gpt-4o': LIMITED })
  })
})

describe('agentModelRef', () => {
  it('routes langdock models to their route block, everything else to the provider id', () => {
    expect(agentModelRef('langdock', 'claude-sonnet-4-5')).toBe('langdock-anthropic/claude-sonnet-4-5')
    expect(agentModelRef('langdock', 'gpt-5.1')).toBe('langdock/gpt-5.1')
    expect(agentModelRef('anthropic', 'claude-sonnet-4-5')).toBe('anthropic/claude-sonnet-4-5')
  })
})

describe('buildAgentRules', () => {
  it('states the precedence over the global AGENTS.md', () => {
    expect(buildAgentRules('Project rule.')).toBe('# Rules\n\nThese apply to every step and message, also where the request does not mention them. On conflict, the request of the step or message wins, then these project rules, then the global AGENTS.md.\n\n# Project rules\n\nProject rule.\n')
  })

  it('is empty without project rules', () => {
    expect(buildAgentRules('  ')).toBe('')
  })
})
