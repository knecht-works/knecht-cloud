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
    // Few entries: opencode adds a prompt-cache breakpoint per
    // file and Anthropic caps cache_control blocks at 4 per request.
    expect(config.instructions).toEqual([RULES_PATH, MEMORY_INDEX_PATH])
    expect(config.provider).toEqual({ anthropic: { options: { apiKey: '{env:KNECHT_AI_KEY}' }, models: { 'claude-sonnet-4-5': {} } } })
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

  it('splits mixed langdock models across both route blocks', () => {
    const config = buildOpencodeConfig({ provider: 'langdock', region: 'eu', model: 'gpt-5.1', subtaskModel: 'claude-haiku-4-5' })
    expect(config.provider!.langdock!.models).toEqual({ 'gpt-5.1': LIMITED })
    expect(config.provider!['langdock-anthropic']!.models).toEqual({ 'claude-haiku-4-5': LIMITED })
    expect(config.small_model).toBe('langdock-anthropic/claude-haiku-4-5')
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
    const rules = buildAgentRules('Project rule.')
    expect(rules).toContain('then these project rules, then the global AGENTS.md')
    expect(rules).toMatch(/\n\n# Project rules\n\nProject rule\.\n$/)
  })
})
