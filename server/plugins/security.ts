import { defineNitroPlugin } from 'nitropack/runtime'
import { onSecurityNotice, replanStale, watchSecurityNotices } from '#server/utils/security'

export default defineNitroPlugin(() => {
  if (process.env.KNECHT_SECURITY === 'off') return
  watchSecurityNotices(notice => onSecurityNotice(notice, project => console.log(`[security] ${notice.id} affects ${project.fullName}`)))
  setInterval(replanStale, 60 * 60 * 1000)
})
