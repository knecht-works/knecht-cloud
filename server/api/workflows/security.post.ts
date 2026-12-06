import { defineEventHandler } from 'h3'
import { createSecurityWorkflow } from '#server/utils/security-trigger'

export default defineEventHandler(() => ({ id: createSecurityWorkflow().id }))
