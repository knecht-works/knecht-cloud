import type { CompositeStep, Step } from '#shared/utils/workflow'
import type { RegisteredAction } from '#server/workflows/actions/types'
import { ddevStartAction } from '#server/workflows/actions/ddev-start'
import { bashAction } from '#server/workflows/actions/bash'
import { aiAction } from '#server/workflows/actions/ai'
import { jsAction } from '#server/workflows/actions/js'
import { httpAction } from '#server/workflows/actions/http'
import { linkCheckAction } from '#server/workflows/actions/link-check'
import { createBranchAction } from '#server/workflows/actions/create-branch'
import { createCommitAction } from '#server/workflows/actions/create-commit'
import { createPrAction } from '#server/workflows/actions/create-pr'
import { commentPrAction } from '#server/workflows/actions/comment-pr'
import { replaceDbBaseAction } from '#server/workflows/actions/replace-db-base'

export type { ActionDef, ActionRuntime, RegisteredAction } from '#server/workflows/actions/types'
export { ActionError } from '#server/workflows/actions/types'

type ActionType = Exclude<Step['type'], CompositeStep['type']>

const ACTION_BY_TYPE: { [T in ActionType]: RegisteredAction<T> } = {
  'ddev-start': ddevStartAction,
  'bash': bashAction,
  'ai': aiAction,
  'js': jsAction,
  'http': httpAction,
  'link-check': linkCheckAction,
  'create-branch': createBranchAction,
  'create-commit': createCommitAction,
  'create-pr': createPrAction,
  'comment-pr': commentPrAction,
  'replace-db-base': replaceDbBaseAction,
}

export const ACTIONS: RegisteredAction[] = Object.values(ACTION_BY_TYPE)

export function actionFor(type: ActionType): RegisteredAction {
  const action: RegisteredAction | undefined = ACTION_BY_TYPE[type]
  if (!action) throw new Error(`Unknown step type: ${type}`)
  return action
}
