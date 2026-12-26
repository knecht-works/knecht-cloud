import { listRunServices, resolveContainerUser, serviceContainerName, WEB_PROJECT_DIR } from '#server/daemon/sandbox'
import { sessionContainer } from '#server/daemon/session-sandbox'
import { reviveEnv } from '#server/daemon/envs'
import { getSettings } from '#server/utils/settings'
import { defaultSshTarget, sshTerminalCommand } from '#server/utils/ssh'
import { requireSessionAction } from '#server/utils/session-actions'
import { touchSessionPreview } from '#server/stores/sessions'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const { session } = requireSessionAction(requireIntParam(event), 'terminal')

  await reviveEnv(session.id)
  const sshTarget = getSettings().sshTarget ?? defaultSshTarget()
  const services = session.tier === 'preview' ? await listRunServices(session.id) : ['web']

  let sshCommands: Record<string, string> | null = null
  if (sshTarget && services.length) {
    const web = sessionContainer(session.id)
    const user = await resolveContainerUser(web)
    sshCommands = Object.fromEntries(services.map(service => [
      service,
      service === 'web'
        ? sshTerminalCommand({ sshTarget, containerName: web, workdir: WEB_PROJECT_DIR, user })
        : sshTerminalCommand({ sshTarget, containerName: serviceContainerName(session.id, service) }),
    ]))
  }

  touchSessionPreview(session.id)

  return { services, sshCommands }
})
