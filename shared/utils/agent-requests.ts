// What the agent needs from the user before it can go on. Belongs to a session.
export type AgentRequest = { id: string } & (
  // `replaces`: the project has a value already, which the suggested one would overwrite.
  | { kind: 'env', key: string, reason: string, suggested?: string, replaces?: boolean }
  | { kind: 'question', text: string, options: string[] }
  // Asks for a database dump, or whether the agent may create a new site.
  | { kind: 'dump', text: string }
  // Proposes the session's database as the one every new session starts with.
  | { kind: 'database', text: string }
)

export type RequestOf<K extends AgentRequest['kind']> = Extract<AgentRequest, { kind: K }>

// The answers to `dump` and `database`. With `uploaded`, the dump is the project's by then.
export const DATABASE_ANSWERS = {
  dump: ['create', 'uploaded'],
  database: ['save', 'uploaded'],
} as const

export interface RequestAnswer {
  id: string
  // The value of an env variable, one of DATABASE_ANSWERS for its kind, or what the user wrote.
  value: string
}
