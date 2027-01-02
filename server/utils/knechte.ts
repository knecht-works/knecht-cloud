import { createError } from 'h3'
import { stringify } from 'yaml'
import { z } from 'zod'
import type { Knecht, NewKnecht } from '#server/db/schema'
import { getKnechtByName, listKnechte } from '#server/stores/knechte'
import { globalAgentNames } from '#server/utils/agent-config'
import { zodBadRequest } from '#server/utils/http'
import { KNECHT_NAME_RE, KNECHT_NAME_RULE } from '#shared/utils/knecht'

// A file named like one of these would reconfigure opencode's own agent instead of adding one.
const OPENCODE_AGENTS = new Set(['build', 'plan', 'general', 'explore', 'compaction', 'summary', 'title'])

const knechtFields = z.object({
  name: z.string().trim()
    .regex(KNECHT_NAME_RE, KNECHT_NAME_RULE),
  description: z.string().trim()
    .min(1, 'Describe what this Knecht is for.')
    .max(300, 'Use at most 300 characters.')
    .transform(text => text.replace(/\s+/g, ' ')),
  instructions: z.string().trim().max(32 * 1024, 'Use at most 32,768 characters.'),
  avatar: z.string().min(1).max(100).nullable(),
})
const newKnecht = knechtFields.partial({ instructions: true, avatar: true })
const knechtPatch = knechtFields.partial().extend({ updateCalls: z.boolean().optional() })

export function parseNewKnecht(body: unknown): NewKnecht {
  const { instructions = '', ...fields } = parse(newKnecht, body)
  return { ...fields, instructions }
}

export const parseKnechtPatch = (body: unknown, id: number) => parse(knechtPatch, body, id)

function parse<T extends typeof newKnecht | typeof knechtPatch>(schema: T, body: unknown, id?: number): z.output<T> {
  const result = schema.safeParse(body)
  if (!result.success) zodBadRequest(result.error, 'Invalid Knecht')
  const message = result.data.name === undefined ? null : nameConflict(result.data.name, id)
  if (message) throw createError({ statusCode: 400, statusMessage: `name: ${message}` })
  return result.data as z.output<T>
}

function nameConflict(name: string, exceptId?: number): string | null {
  const existing = getKnechtByName(name)
  if (existing && existing.id !== exceptId) return 'Another Knecht has this name.'
  if (OPENCODE_AGENTS.has(name)) return 'This is the name of a built-in agent.'
  if (globalAgentNames().has(name)) return 'An agent in the global opencode config has this name.'
  return null
}

export function knechtAgentFile({ description, instructions }: Pick<Knecht, 'description' | 'instructions'>): string {
  return `---\n${stringify({ description, mode: 'subagent' }, { lineWidth: 0 })}---\n${instructions}\n`
}

// The global config can gain an agent with a Knecht's name after the Knecht was created; that agent wins.
export function knechtAgentFiles(): Record<string, string> {
  const taken = globalAgentNames()
  return Object.fromEntries(listKnechte()
    .filter(k => !taken.has(k.name))
    .map(k => [`agents/${k.name}.md`, knechtAgentFile(k)]))
}
