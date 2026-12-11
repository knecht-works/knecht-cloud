import { z } from 'zod'

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other'
export type ToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed'
export type StopReason = 'end_turn' | 'max_tokens' | 'refusal' | 'cancelled'

const RecordSchema = z.record(z.string(), z.unknown())

export const ModelRefSchema = z.object({
  providerID: z.string(),
  id: z.string(),
})
export type ModelRef = z.infer<typeof ModelRefSchema>

export const TokenCountsSchema = z.object({
  input: z.number().optional(),
  output: z.number().optional(),
  reasoning: z.number().optional(),
  cache: z.object({
    read: z.number().optional(),
    write: z.number().optional(),
  }).optional(),
})
export type TokenCounts = z.infer<typeof TokenCountsSchema>

export const SessionInfoSchema = z.object({
  id: z.string(),
  model: ModelRefSchema.nullish(),
  cost: z.number().optional(),
  tokens: TokenCountsSchema.optional(),
})
export type SessionInfo = z.infer<typeof SessionInfoSchema>

export const SessionEnvelopeSchema = z.object({
  data: SessionInfoSchema,
})

export const ContextUsageResponseSchema = z.object({
  data: z.object({
    window: z.object({
      measured: z.number().optional(),
      limit: z.number().optional(),
    }).optional(),
  }).optional(),
})

export const ModelListResponseSchema = z.object({
  data: z.array(z.object({
    id: z.string().optional(),
    providerID: z.string().optional(),
    limit: z.object({
      context: z.number().optional(),
    }).optional(),
  })).optional(),
})

export const SessionMessageSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  text: z.string().optional(),
  content: z.array(z.object({
    type: z.string().optional(),
    text: z.string().optional(),
  }).passthrough()).optional(),
}).passthrough()
export type SessionMessage = z.infer<typeof SessionMessageSchema>

export const MessageListResponseSchema = z.object({
  data: z.array(SessionMessageSchema).optional(),
})

const ContentPartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
}).passthrough()

const ProviderErrorSchema = z.union([
  z.string(),
  z.object({
    type: z.string().optional(),
    message: z.string().optional(),
    status: z.number().optional(),
    response: z.object({
      body: z.unknown().optional(),
    }).passthrough().optional(),
  }).passthrough(),
])
export type ProviderError = z.infer<typeof ProviderErrorSchema>

const BaseEventSchema = z.object({
  type: z.string(),
  created: z.number().optional(),
  data: RecordSchema.optional(),
})

const SessionDataSchema = z.object({
  sessionID: z.string(),
}).passthrough()

export const OpencodeEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('server.connected'), created: z.number().optional(), data: RecordSchema.optional() }),
  z.object({ type: z.literal('server.heartbeat'), created: z.number().optional(), data: RecordSchema.optional() }),
  z.object({
    type: z.literal('session.created'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      parentID: z.string().nullish(),
      title: z.string().nullish(),
    }),
  }),
  z.object({
    type: z.literal('experimental.job.updated'),
    created: z.number().optional(),
    data: z.object({
      info: z.object({
        kind: z.string().optional(),
        childSessionID: z.string().optional(),
        agent: z.string().optional(),
      }).passthrough().optional(),
    }).passthrough(),
  }),
  z.object({
    type: z.literal('form.created'),
    created: z.number().optional(),
    data: z.object({
      form: z.object({
        id: z.string(),
        sessionID: z.string(),
      }).passthrough(),
    }).passthrough(),
  }),
  z.object({
    type: z.literal('permission.asked'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({ id: z.string() }),
  }),
  z.object({
    type: z.literal('session.execution.started'),
    created: z.number().optional(),
    data: SessionDataSchema,
  }),
  z.object({
    type: z.literal('session.execution.succeeded'),
    created: z.number().optional(),
    data: SessionDataSchema,
  }),
  z.object({
    type: z.literal('session.execution.interrupted'),
    created: z.number().optional(),
    data: SessionDataSchema,
  }),
  z.object({
    type: z.literal('session.execution.failed'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      error: ProviderErrorSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.step.started'),
    created: z.number().optional(),
    data: SessionDataSchema,
  }),
  z.object({
    type: z.literal('session.step.ended'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      finish: z.string().nullish(),
      tokens: TokenCountsSchema.nullish(),
      cost: z.number().nullish(),
    }),
  }),
  z.object({
    type: z.literal('session.usage.updated'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      cost: z.number().nullish(),
    }),
  }),
  z.object({
    type: z.literal('session.compaction.started'),
    created: z.number().optional(),
    data: SessionDataSchema,
  }),
  z.object({
    type: z.literal('session.compaction.ended'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      text: z.string().nullish(),
    }),
  }),
  z.object({
    type: z.literal('session.compaction.failed'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      error: ProviderErrorSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.retry.scheduled'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      attempt: z.number().optional(),
      at: z.number().optional(),
      error: ProviderErrorSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.text.delta'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      assistantMessageID: z.string().nullish(),
      delta: z.string(),
    }),
  }),
  z.object({
    type: z.literal('session.text.ended'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      assistantMessageID: z.string().nullish(),
      text: z.string(),
    }),
  }),
  z.object({
    type: z.literal('session.tool.input.started'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      id: z.string(),
      name: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal('session.tool.called'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      id: z.string(),
      name: z.string().optional(),
      input: RecordSchema.optional(),
      metadata: RecordSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.tool.progress'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      id: z.string(),
      content: z.array(ContentPartSchema).optional(),
      metadata: RecordSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.tool.success'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      id: z.string(),
      content: z.array(ContentPartSchema).optional(),
      metadata: RecordSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('session.tool.failed'),
    created: z.number().optional(),
    data: SessionDataSchema.extend({
      id: z.string(),
      content: z.array(ContentPartSchema).optional(),
      metadata: RecordSchema.optional(),
      error: ProviderErrorSchema.optional(),
    }),
  }),
])

export type OpencodeEvent = z.infer<typeof OpencodeEventSchema>

const EXECUTION_LIFECYCLE = new Set([
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.interrupted',
  'session.execution.failed',
])

// Strict schema decode with a minimal envelope fallback for execution lifecycle events,
// so an upstream schema addition in opencode never wedges a running turn.
export function parseOpencodeEvent(raw: unknown): OpencodeEvent | null {
  const parsed = OpencodeEventSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  const envelope = BaseEventSchema.safeParse(raw)
  if (!envelope.success) return null
  const { type, created, data } = envelope.data
  if (!EXECUTION_LIFECYCLE.has(type) || typeof data?.sessionID !== 'string') return null
  if (type === 'session.execution.failed') {
    const err = ProviderErrorSchema.safeParse(data.error)
    return { type: 'session.execution.failed', created, data: { sessionID: data.sessionID, error: err.success ? err.data : undefined } }
  }
  return { type: type as 'session.execution.started' | 'session.execution.succeeded' | 'session.execution.interrupted', created, data: { sessionID: data.sessionID } }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseModelRef(model: string): ModelRef | null {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return null
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) }
}

export function formatModelRef(ref: ModelRef | null | undefined): string | null {
  return ref ? `${ref.providerID}/${ref.id}` : null
}

export function totalTokens(tokens: TokenCounts): number {
  return (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)
}

export function extractMessageText(message: SessionMessage | undefined): string {
  if (!message) return ''
  if (message.text?.trim()) return message.text.trim()
  return (message.content ?? [])
    .map(c => c.type === 'text' && typeof c.text === 'string' ? c.text : '')
    .filter(Boolean)
    .join('\n')
    .trim()
}

function extractBodyMessage(body: unknown): string | null {
  let parsed: unknown = body
  if (typeof body === 'string') {
    const trimmed = body.trim()
    if (!trimmed) return null
    try {
      parsed = JSON.parse(trimmed)
    }
    catch {
      return trimmed.length <= 240 ? trimmed : null
    }
  }
  if (!isRecord(parsed)) return null
  if (isRecord(parsed.error) && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
    return parsed.error.message.trim()
  }
  if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim()
  if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim()
  return null
}

export function formatProviderError(err: unknown): string {
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (isRecord(err)) {
    const status = typeof err.status === 'number' ? err.status : null
    const bodyMessage = isRecord(err.response) ? extractBodyMessage(err.response.body) : null
    const rawMessage = typeof err.message === 'string' ? err.message.trim() : ''
    const base = bodyMessage && (!rawMessage || /^provider\b|^api\s*error$|^http \d+/i.test(rawMessage))
      ? bodyMessage
      : rawMessage || bodyMessage || 'opencode execution failed'
    return status && !base.includes(String(status)) ? `${base} (HTTP ${status})` : base
  }
  return 'opencode execution failed'
}
