import { defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'
import { coreDependencies } from '#server/utils/health'

export default defineEventHandler(async event => ({ dependencies: await coreDependencies(requireProject(requireIntParam(event))) }))
