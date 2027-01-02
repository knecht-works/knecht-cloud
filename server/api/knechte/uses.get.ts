import { defineEventHandler } from 'h3'
import { knechtUses } from '#server/utils/knecht-uses'

export default defineEventHandler(() => knechtUses())
