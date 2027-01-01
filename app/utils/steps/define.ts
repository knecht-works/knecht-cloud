import type { Step } from '#shared/utils/workflow'
import type { StepKind } from '~/utils/dashboard'

export interface StepField {
  key: string
  label: string
  input: 'text' | 'textarea' | 'switch' | 'model' | 'code'
  lang?: 'javascript' | 'bash' | 'markdown'
  hint?: string
  placeholder?: string
  required?: boolean
  rows?: number
  vars?: boolean
  knechte?: boolean
  width?: 25 | 50 | 75
}

export interface StepVar {
  path: string
  hint: string
}

export interface StepMeta {
  icon: string
  kind: StepKind
  label: string
  detail: string
}

export interface StepDef<T extends Step['type']> {
  type: T
  label: string
  hint: string
  kind: StepKind
  icon: string
  group: string
  fields: StepField[]
  outputs: StepVar[]
  dynamicOutputs?(step: Extract<Step, { type: T }>): StepVar[]
  make(): Extract<Step, { type: T }>
  meta?(step: Extract<Step, { type: T }>): Partial<StepMeta>
}

export type RegisteredStepDef<T extends Step['type'] = Step['type']> = Omit<StepDef<Step['type']>, 'type'> & { type: T }

export function defineStep<T extends Step['type']>(def: StepDef<T>): RegisteredStepDef<T> {
  return def as unknown as RegisteredStepDef<T>
}
