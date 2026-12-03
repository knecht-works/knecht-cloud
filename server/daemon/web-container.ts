import { execa } from 'execa'
import { WEB_MEM_LIMIT } from '#server/daemon/ddev'
import { webContainerName } from '#server/daemon/sandbox'

const OUTPUT_TAIL_LINES = 40

// Read before the failed boot's cleanup: `ddev stop` removes the container with its log and state.
// Docker flags OOMKilled also when only a process inside was killed and the container kept running.
export async function webContainerFailure(sessionId: number, since: Date, { startFailed }: { startFailed: boolean }): Promise<string> {
  const name = webContainerName(sessionId)
  const { stdout, exitCode } = await execa('docker', ['inspect', '-f', '{{.State.Running}} {{.State.OOMKilled}} {{.State.ExitCode}}', name], { reject: false })
  if (exitCode !== 0) return ''
  const [running, oomKilled, containerExit] = stdout.trim().split(' ')
  let report = ''
  if (oomKilled === 'true') report += `\n▶ The web container ran out of memory (limit ${WEB_MEM_LIMIT}), so a process in it was killed\n`
  else if (running !== 'true') report += `\n▶ The web container stopped (exit code ${containerExit})\n`
  if (running !== 'true' || startFailed) {
    const { all } = await execa('docker', [
      'logs', '--since', String(Math.floor(since.getTime() / 1000)), '--tail', String(OUTPUT_TAIL_LINES), name,
    ], { all: true, reject: false })
    if (all?.trim()) report += `\n▶ Web container output (last lines)\n${all.trimEnd()}\n`
  }
  return report
}
