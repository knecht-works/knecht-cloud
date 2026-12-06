import { defineNitroPlugin } from 'nitropack/runtime'
import { onSecurityNotice, replanStale, watchSecurityNotices } from '#server/utils/security'
import { fireSecurityTriggers } from '#server/utils/security-trigger'

export default defineNitroPlugin(() => {
  if (process.env.KNECHT_SECURITY === 'off') return
  watchSecurityNotices(notice => onSecurityNotice(notice, (project, plan, noticeIds) => {
    const runIds = fireSecurityTriggers(project, plan, noticeIds)
    if (runIds.length) console.log(`[security] ${noticeIds.join(', ')} affects ${project.fullName} → run(s) ${runIds.join(', ')}`)
  }))
  setInterval(replanStale, 60 * 60 * 1000)
})
