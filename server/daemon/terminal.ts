import { randomUUID } from 'node:crypto'
import Docker from 'dockerode'
import { resolveContainerUser, serviceContainerName, WEB_PROJECT_DIR } from '#server/daemon/sandbox'
import { sessionContainer } from '#server/daemon/session-sandbox'
import { reviveEnv } from '#server/daemon/envs'

const docker = new Docker({ socketPath: '/var/run/docker.sock' })

const TERMINAL_TAG = 'KNECHT_TERMINAL'

// As when a real terminal goes away, only the shell gets the signal and passes it on to its jobs, not to what was detached.
// Those jobs inherit the tag too, but only the process `docker exec` started has no parent in the container.
const HANG_UP_SCRIPT = [
  'for p in /proc/[0-9]*; do',
  '  grep -q "^PPid:[[:space:]]*0$" "$p/status" && tr "\\0" "\\n" < "$p/environ" | grep -qxF "$1" && kill -HUP "${p#/proc/}"',
  'done',
].join('\n')

export interface RunTerminal {
  stream: NodeJS.ReadWriteStream
  resize: (cols: number, rows: number) => void
  close: () => Promise<void>
}

export async function openRunTerminal(
  sessionId: number,
  service: string,
  size: { cols: number, rows: number },
): Promise<RunTerminal> {
  // A code session's workspace starts on first use.
  if (service === 'web') await reviveEnv(sessionId)
  const name = service === 'web' ? sessionContainer(sessionId) : serviceContainerName(sessionId, service)
  const container = docker.getContainer(name)
  const tag = `${TERMINAL_TAG}=${randomUUID()}`
  const identity = service === 'web'
    ? await resolveContainerUser(name).then(u => ({
        User: `${u.uid}:${u.gid}`,
        WorkingDir: WEB_PROJECT_DIR,
        Env: [`HOME=${u.home}`, `USER=${u.user}`, tag],
        Cmd: ['bash', '-l'],
      }))
    : { Env: [tag], Cmd: ['bash'] }
  const exec = await container.exec({
    ...identity,
    Tty: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
  })
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true })
  await exec.resize({ w: size.cols, h: size.rows }).catch(() => {})
  // Docker leaves the process of a dropped exec running.
  const hangUp = async () => {
    stream.destroy()
    try {
      const exec = await container.exec({ ...identity, Env: [], Cmd: ['sh', '-c', HANG_UP_SCRIPT, 'knecht-hangup', tag] })
      // Unread, even the empty answer keeps its connection to Docker open.
      ;(await exec.start({ Detach: true })).resume()
    }
    catch {
      // The container is gone or stopping, and the shell with it.
    }
  }
  let closing: Promise<void> | undefined
  return {
    stream,
    resize: (cols, rows) => void exec.resize({ w: cols, h: rows }).catch(() => {}),
    close: () => closing ??= hangUp(),
  }
}
