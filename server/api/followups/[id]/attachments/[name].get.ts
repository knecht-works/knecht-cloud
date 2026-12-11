import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import { getFollowup } from '#server/stores/followups'
import { followupAttachmentsDir } from '#server/utils/attachments'
import { defineEventHandler, getRouterParam, createError, setHeader, sendStream } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { inlineAttachmentType } from '#shared/utils/followup'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const name = getRouterParam(event, 'name') ?? ''
  const row = getFollowup(id)
  const attachment = row?.attachments.find(a => a.name === name)
  const path = attachment && join(followupAttachmentsDir(id), attachment.name)
  if (!attachment || !path || !existsSync(path)) {
    throw createError({ statusCode: 404, statusMessage: 'Attachment not found' })
  }
  const image = inlineAttachmentType(attachment.type)
  setHeader(event, 'content-type', image ?? 'application/octet-stream')
  setHeader(event, 'x-content-type-options', 'nosniff')
  if (!image) setHeader(event, 'content-disposition', `attachment; filename="${attachment.name}"`)
  setHeader(event, 'content-length', attachment.size)
  setHeader(event, 'cache-control', 'private, max-age=3600')
  return sendStream(event, createReadStream(path))
})
