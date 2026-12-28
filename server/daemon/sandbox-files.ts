import { execa } from 'execa'
import { removeTree } from '#server/utils/storage'
import { ddevWebImage } from '#server/daemon/sandbox'

const OWNER = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`

// Offline and with only `dir` mounted: a link the sandbox left in there leads nowhere on the host.
async function runAsRoot(dir: string, script: string): Promise<void> {
  await execa('docker', [
    'run', '--rm', '--network', 'none', '--user', '0:0',
    '--mount', `type=bind,src=${dir},dst=/tree`, '--workdir', '/tree',
    '--entrypoint', 'sh', await ddevWebImage(),
    '-c', script,
  ])
}

// The sandbox has sudo, so a folder it writes to can hold files of root.
export async function removeSandboxTree(path: string): Promise<void> {
  try {
    await removeTree(path)
  }
  catch {
    await runAsRoot(path, `chown -Rh ${OWNER} .`).catch(() => {})
    await removeTree(path)
  }
}
