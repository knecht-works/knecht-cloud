import { defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'
import { projectSecurity } from '#server/utils/security'

export default defineEventHandler(event => projectSecurity(requireProject(requireIntParam(event))))
