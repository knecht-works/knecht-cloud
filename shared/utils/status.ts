export const RUN_STATUSES = ['queued', 'running', 'success', 'failed', 'cancelled'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const RUN_STEP_STATUSES = ['running', 'success', 'failed', 'cancelled'] as const
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number]

export const TURN_STATUSES = ['queued', 'running', 'success', 'failed'] as const
export type TurnStatus = (typeof TURN_STATUSES)[number]

export const ITEM_STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]
