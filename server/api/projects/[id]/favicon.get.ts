import { createError, defineEventHandler, setResponseHeaders } from 'h3'
import { requireProject } from '#server/stores/projects'
import { decodeFavicon } from '#server/utils/favicon'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const project = requireProject(requireIntParam(event))
  const icon = project.favicon ? decodeFavicon(project.favicon) : null
  if (!icon) throw createError({ statusCode: 404, statusMessage: 'No favicon.' })
  setResponseHeaders(event, {
    'content-type': icon.type,
    'x-content-type-options': 'nosniff',
    // faviconUrl versions the URL by content, so a changed icon gets a new URL.
    'cache-control': 'private, max-age=31536000, immutable',
    // The icon comes from the project's dev server: an SVG opened directly must not run script on the dashboard origin.
    'content-security-policy': 'default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; frame-ancestors \'none\'; sandbox',
  })
  return icon.body
})
