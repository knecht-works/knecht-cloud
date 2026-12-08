import { defineNitroPlugin } from 'nitropack/runtime'
import { onNewSecurityIssues, onSecurityNotice, replanStale, watchSecurityNotices } from '#server/utils/security'
import { fireSecurityTriggers } from '#server/utils/security-trigger'

export default defineNitroPlugin(() => {
  onNewSecurityIssues((project, plan, noticeIds) => {
    const runIds = fireSecurityTriggers(project, plan, noticeIds)
    if (runIds.length) console.log(`[security] ${noticeIds.join(', ')} affects ${project.fullName} → run(s) ${runIds.join(', ')}`)
  })
  watchSecurityNotices(onSecurityNotice)
  replanStale()
  setInterval(replanStale, 60 * 60 * 1000)
})
