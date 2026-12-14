import { hostPressure } from '#server/daemon/host-pressure'
import { defineEventHandler } from 'h3'

export default defineEventHandler(() => hostPressure())
