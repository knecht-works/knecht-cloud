import { defineEventHandler } from 'h3'
import { listKnechtNoteViews } from '#server/stores/knecht-notes'
import { requireKnecht } from '#server/stores/knechte'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(event => listKnechtNoteViews(requireKnecht(requireIntParam(event)).id))
