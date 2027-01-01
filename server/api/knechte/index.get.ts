import { defineEventHandler } from 'h3'
import { listKnechte } from '#server/stores/knechte'

export default defineEventHandler(() => listKnechte())
