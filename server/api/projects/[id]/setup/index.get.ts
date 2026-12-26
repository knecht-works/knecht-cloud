import { requireProject } from '#server/stores/projects'
import { projectSetup } from '#server/utils/project-setup'
import { requireIntParam } from '#server/utils/http'
import { defineEventHandler } from 'h3'

export default defineEventHandler(event => projectSetup(requireProject(requireIntParam(event))))
