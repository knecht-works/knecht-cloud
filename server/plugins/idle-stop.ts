import { archiveStaleEnvs, reapExpiredArchives, reapIdleEnvs } from '#server/daemon/envs'
import { closeAllOpencodeServers } from '#server/daemon/opencode-server'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin((nitroApp) => {
  setInterval(() => {
    void reapIdleEnvs()
    void archiveStaleEnvs()
    void reapExpiredArchives()
  }, 60_000)
  nitroApp.hooks.hook('close', () => closeAllOpencodeServers())
})
