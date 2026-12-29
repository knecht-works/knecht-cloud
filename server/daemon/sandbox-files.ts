import { execa } from 'execa'
import { normalizeSharedFolder, removeTree } from '#server/utils/storage'
import { ddevWebImage, execInContainer } from '#server/daemon/sandbox'

const OWNER = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`

// Offline and with only `dir` mounted: a link the sandbox left in there leads nowhere on the host.
async function runAsRoot(dir: string, script: string, args: string[] = []): Promise<void> {
  await execa('docker', [
    'run', '--rm', '--network', 'none', '--user', '0:0',
    '--mount', `type=bind,src=${dir},dst=/tree`, '--workdir', '/tree',
    '--entrypoint', 'sh', await ddevWebImage(),
    '-c', script, 'knecht', ...args,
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

// Stops at a link: docker follows it inside the container it mounts into.
const OWN_MOUNT_POINTS = `
set -f
IFS=/
for folder; do
  path=.
  for part in $folder; do
    path="$path/$part"
    [ -L "$path" ] && break
    [ -d "$path" ] || mkdir "$path" || exit
    chown ${OWNER} "$path" || exit
  done
done`

// Docker creates a missing mount point and its parents as root, and then the project cannot write next to it.
export async function prepareMountPoints(checkoutDir: string, folders: string[]): Promise<void> {
  const paths = folders.map(normalizeSharedFolder).filter(p => p !== null)
  if (paths.length) await runAsRoot(checkoutDir, OWN_MOUNT_POINTS, paths)
}

// A persistent folder covers the files the repository has in there: git would call them deleted, or changed once it has newer ones.
export async function restoreCoveredFiles(container: string, folders: string[]): Promise<void> {
  const paths = folders.map(normalizeSharedFolder).filter(p => p !== null)
  const script = 'git ls-files -z -- "$@" | git checkout-index -f -z --stdin'
  if (paths.length) await execInContainer(container, ['sh', '-c', script, 'knecht', ...paths])
}
