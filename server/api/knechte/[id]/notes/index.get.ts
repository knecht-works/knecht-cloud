import { defineEventHandler } from 'h3'
import { requireKnecht } from '#server/stores/knechte'
import { knechtMemory } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(event => knechtMemory.views(requireKnecht(requireIntParam(event)).id))
