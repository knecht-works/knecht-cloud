import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import type { ActionRuntime } from '#server/workflows/actions/types'

// The checkout is sandbox-writable, so Knecht only touches these paths through the
// sandbox: on the host, a planted symlink would redirect writes and reads to Knecht's own files.
export const AGENT_CONFIG_SUBDIR = '.knecht/opencode'

type Sandbox = ActionRuntime['sandbox']

// These dirs are replaced, never merged: files removed from the global config must not linger,
// and neither must `memory`, which held the project memory until it became notes.
const INSTALL_SCRIPT = `set -e
d=${AGENT_CONFIG_SUBDIR}
mkdir -p "$d"
rm -rf "$d/memory" "$d/skills" "$d/commands" "$d/agents"
tar -xf - -C "$d"`

export async function installAgentFiles(sandbox: Sandbox, files: Record<string, string | Uint8Array>): Promise<void> {
  const staging = await mkdtemp(join(tmpdir(), 'knecht-agent-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(staging, path, '..'), { recursive: true })
      await writeFile(join(staging, path), text)
    }
    const { stdout: archive } = await execa('tar', ['-cf', '-', '-C', staging, '.'], { encoding: 'buffer' })
    await sandbox.exec(['sh', '-c', INSTALL_SCRIPT], { input: archive })
  }
  finally {
    await rm(staging, { recursive: true, force: true })
  }
}
