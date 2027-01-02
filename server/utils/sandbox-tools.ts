import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { toolsDir } from '#server/utils/storage'

export const IDE_CONTAINER_DIR = '/usr/local/lib/openvscode-server'

interface SandboxTool {
  name: string
  // `asset` is bundled from sandbox/, `image` is built in the Dockerfile, `download` is fetched at boot.
  from: 'asset' | 'image' | 'download'
  dest: string
}

export const SANDBOX_TOOLS: SandboxTool[] = [
  { name: 'knecht-git', from: 'asset', dest: '/usr/local/bin/knecht-git' },
  { name: 'knecht-reply', from: 'asset', dest: '/usr/local/bin/knecht-reply' },
  { name: 'knecht-label', from: 'asset', dest: '/usr/local/bin/knecht-label' },
  { name: 'knecht-status', from: 'asset', dest: '/usr/local/bin/knecht-status' },
  { name: 'knecht-object', from: 'asset', dest: '/usr/local/bin/knecht-object' },
  { name: 'knecht-preview', from: 'asset', dest: '/usr/local/bin/knecht-preview' },
  { name: 'knecht-logs', from: 'asset', dest: '/usr/local/bin/knecht-logs' },
  { name: 'knecht-ask', from: 'asset', dest: '/usr/local/bin/knecht-ask' },
  { name: 'knecht-project-memory', from: 'asset', dest: '/usr/local/bin/knecht-project-memory' },
  { name: 'knecht-subagent-memory', from: 'asset', dest: '/usr/local/bin/knecht-subagent-memory' },
  { name: 'knecht-setup', from: 'asset', dest: '/usr/local/bin/knecht-setup' },
  { name: 'knecht-bridge-lib', from: 'asset', dest: '/usr/local/lib/knecht-bridge-lib' },
  // Shadows the stock in-container ddev shim, which silently no-ops.
  { name: 'ddev-shim', from: 'asset', dest: '/usr/local/bin/ddev' },
  { name: 'knecht-forward', from: 'image', dest: '/usr/local/bin/knecht-forward' },
  { name: 'knecht-run', from: 'image', dest: '/usr/local/bin/knecht-run' },
  { name: 'opencode', from: 'download', dest: '/usr/local/bin/opencode' },
  { name: 'openvscode-server', from: 'download', dest: IDE_CONTAINER_DIR },
]

export function sandboxToolNames(from: SandboxTool['from']): string[] {
  return SANDBOX_TOOLS.filter(t => t.from === from).map(t => t.name)
}

// Only assets are always there: `nuxt dev` outside the image has no binaries, and a download can still be running.
export function sandboxToolMounts(): string[] {
  return SANDBOX_TOOLS.flatMap(({ name, from, dest }) => {
    const host = join(toolsDir(), name)
    if (existsSync(host)) return [`${host}:${dest}:ro`]
    if (from === 'asset') throw new Error(`The sandbox tool ${name} is missing in ${toolsDir()}. Restart Knecht to stage it again.`)
    return []
  })
}
