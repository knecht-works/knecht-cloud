import { type AiProviderId, type LangdockRegion, langdockAnthropicBaseUrl, langdockBaseUrl, stripLegacyModelPrefix } from '#shared/utils/ai'

// Instance and project rules share ONE file: opencode adds a prompt-cache breakpoint
// per instructions entry and Anthropic caps cache_control blocks at 4 per request.
export const RULES_PATH = '/var/www/html/.knecht/opencode/rules.md'
export const MEMORY_INDEX_PATH = '/var/www/html/.knecht/opencode/memory/MEMORY.md'
export const AGENT_KEY_ENV = 'KNECHT_AI_KEY'
const AGENT_KEY_REF = `{env:${AGENT_KEY_ENV}}`

// opencode never compacts a model without a context limit. Well below Langdock's default quota of 1M tokens per minute.
const LANGDOCK_MODEL = { limit: { context: 200_000, output: 32_000 } }

export interface OpencodeConfigInput {
  provider: AiProviderId
  region: LangdockRegion
  model: string
  subtaskModel: string | null
  mcp?: Record<string, OpencodeMcpServer>
  // From the global opencode.json.
  permission?: unknown
}

export type OpencodeMcpServer = {
  type: 'remote'
  url: string
  headers: Record<string, string>
  // Knecht does the OAuth flow itself; opencode's own would wait for a browser in the sandbox.
  oauth: false
  enabled: true
} | {
  type: 'local'
  command: string[]
  enabled: true
}

export interface OpencodeConfig {
  $schema: string
  instructions: string[]
  model: string
  permission: unknown
  websearch: { provider: 'random' }
  small_model?: string
  provider?: Record<string, {
    npm?: string
    name?: string
    options: { baseURL?: string, apiKey: string, setCacheKey?: false }
    models?: Record<string, object>
  }>
  mcp?: Record<string, OpencodeMcpServer>
}

export function langdockProviderKey(bareModel: string): 'langdock' | 'langdock-anthropic' {
  return bareModel.startsWith('claude') ? 'langdock-anthropic' : 'langdock'
}

export function agentModelRef(provider: AiProviderId, bareModel: string): string {
  const key = provider === 'langdock' ? langdockProviderKey(bareModel) : provider
  return `${key}/${bareModel}`
}

const RULES_PRECEDENCE = '# Rules\n\nThese apply to every step and message, also where the request does not mention them. On conflict, the request of the step or message wins, then these project rules, then the global AGENTS.md.'

export function buildAgentRules(project: string): string {
  return project.trim() ? `${RULES_PRECEDENCE}\n\n# Project rules\n\n${project.trim()}\n` : ''
}

export function buildOpencodeConfig(input: OpencodeConfigInput): OpencodeConfig {
  const models = [input.model, ...(input.subtaskModel ? [input.subtaskModel] : [])]
    .map(stripLegacyModelPrefix)
  // The sandbox is the permission boundary; without this every tool call would stall on approval.
  // opencode applies the last matching rule, so the global config's rules narrow the allow down.
  const permission = typeof input.permission === 'object' && input.permission !== null && !Array.isArray(input.permission)
    ? { '*': 'allow', ...input.permission }
    : input.permission ?? 'allow'
  const config: OpencodeConfig = {
    $schema: 'https://opencode.ai/config.json',
    instructions: [RULES_PATH, MEMORY_INDEX_PATH],
    model: agentModelRef(input.provider, models[0]!),
    permission,
    // Pre-selects a provider so opencode's built-in websearch does not stall on an interactive consent form.
    websearch: { provider: 'random' },
  }
  if (input.subtaskModel) config.small_model = agentModelRef(input.provider, models[1]!)
  if (input.mcp && Object.keys(input.mcp).length) config.mcp = input.mcp
  // Without an explicit apiKey opencode looks the key up under a per-provider env name.
  // A model missing from the catalog bundled into the binary is "not found", and the session falls back to a free OpenCode model.
  if (input.provider !== 'langdock') {
    config.provider = { [input.provider]: { options: { apiKey: AGENT_KEY_REF }, models: Object.fromEntries(models.map(m => [m, {}])) } }
  }
  // @ai-sdk/openai, not openai-compatible: Langdock's chat/completions route rejects
  // function tools combined with reasoning_effort (GPT-5.x); the Responses API accepts both.
  if (input.provider === 'langdock') {
    config.provider = {}
    const openai = models.filter(m => langdockProviderKey(m) === 'langdock')
    const anthropic = models.filter(m => langdockProviderKey(m) === 'langdock-anthropic')
    if (openai.length) {
      config.provider.langdock = {
        npm: '@ai-sdk/openai',
        name: 'Langdock',
        options: {
          baseURL: langdockBaseUrl(input.region),
          apiKey: AGENT_KEY_REF,
          setCacheKey: false,
        },
        models: Object.fromEntries(openai.map(m => [m, LANGDOCK_MODEL])),
      }
    }
    if (anthropic.length) {
      config.provider['langdock-anthropic'] = {
        npm: '@ai-sdk/anthropic',
        name: 'Langdock (Anthropic)',
        options: {
          baseURL: langdockAnthropicBaseUrl(input.region),
          apiKey: AGENT_KEY_REF,
        },
        models: Object.fromEntries(anthropic.map(m => [m, LANGDOCK_MODEL])),
      }
    }
  }
  return config
}
