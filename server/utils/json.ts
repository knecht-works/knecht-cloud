import type { z } from 'zod'

export function parseJson<T>(text: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(text))
}

export function tryParseJson(text: string): unknown
export function tryParseJson<T>(text: string, schema: z.ZodType<T>): T | undefined
export function tryParseJson(text: string, schema?: z.ZodType): unknown {
  try {
    return schema ? parseJson(text, schema) : JSON.parse(text)
  }
  catch {
    return undefined
  }
}
