import { defineEventHandler } from 'h3'
import { projectMemory } from '#server/stores/notes'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'

// All of them are from this project, so its name says nothing.
export default defineEventHandler(event =>
  projectMemory.views(requireProject(requireIntParam(event)).id).map(note => ({ ...note, projectName: null })))
