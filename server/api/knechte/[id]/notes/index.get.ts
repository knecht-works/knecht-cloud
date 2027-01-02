import { defineEventHandler } from 'h3'
import { listKnechtNotes } from '#server/stores/knecht-notes'
import { requireKnecht } from '#server/stores/knechte'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(event => listKnechtNotes(requireKnecht(requireIntParam(event)).id))
