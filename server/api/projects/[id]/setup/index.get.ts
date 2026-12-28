import { defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'
import { projectSetup } from '#server/utils/project-setup'

export default defineEventHandler(event => projectSetup(requireProject(requireIntParam(event))))
