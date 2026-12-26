import { requireSessionView } from '#server/utils/session-view'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(event => requireSessionView(requireIntParam(event)))
