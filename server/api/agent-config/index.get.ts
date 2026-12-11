import { defineEventHandler } from 'h3'
import { agentConfigView } from '#server/utils/agent-config'

export default defineEventHandler(() => agentConfigView())
