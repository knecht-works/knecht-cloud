import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { parse, stringify } from 'yaml'
import { toolsDir } from '#server/utils/storage'
import { readSandboxAsset } from '#server/utils/sandbox-assets'
import { sandboxToolNames } from '#server/utils/sandbox-tools'
import { stageIde } from '#server/daemon/ide'
import { ensureSharedWebImage, warmUpDdev } from '#server/daemon/sandbox'
import { defineNitroPlugin } from 'nitropack/runtime'

// Without this global config the first `ddev start` boots a router that collides
// with Caddy on :80/:443. ~/.ddev because daemon/sandbox.ts strips XDG_CONFIG_HOME.
// Outside the image (nuxt dev on a Mac) ~/.ddev is the developer's own, so leave it alone.
export default defineNitroPlugin(() => {
  try {
    if (process.env.KNECHT_CONTAINER) ensureDdevGlobalConfig()
  }
  catch (e) {
    console.error('ddev global config setup failed:', (e as Error).message)
  }
  void warmUpDdev().then(ensureSharedWebImage).catch(e =>
    console.error('shared web image build failed:', (e as Error).message))
  void stageSandboxAssets().catch(e =>
    console.error('sandbox assets staging failed:', (e as Error).message))
  void stageOpencode(toolsDir(), process.arch).catch(e =>
    console.error('opencode staging failed:', (e as Error).message))
  void stageSandboxBinaries().catch(e =>
    console.error('sandbox binaries staging failed:', (e as Error).message))
  void stageIde().catch(e =>
    console.error('openvscode-server staging failed:', (e as Error).message))
})

// Bump only after a turn against it: the ACP updates and the config keys change between releases.
// The hashes come from the release's SHA256SUMS; pinned, a replaced release asset is refused.
const OPENCODE_VERSION = '2.5.0'
const OPENCODE_SHA256: Record<'arm64' | 'x64', string> = {
  arm64: '23ca0076a63c187405eb16a659cb4de319200b16d022915baa84fda5f759836c',
  x64: '2f98ccdfaeb230b02cefc2088cf550bd35bc4e25118d1e4def4da953acd3e128',
}

const SANDBOX_BIN_DIR = '/usr/local/lib/knecht'

const GLOBAL_CONFIG: Record<string, unknown> = {
  omit_containers: ['ddev-router', 'ddev-ssh-agent'],
  performance_mode: 'none',
  instrumentation_opt_in: false,
}

function ensureDdevGlobalConfig(): void {
  const dir = join(homedir(), '.ddev')
  const file = join(dir, 'global_config.yaml')
  mkdirSync(dir, { recursive: true })
  const current = existsSync(file)
    ? (parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null) ?? {}
    : {}
  const merged = { ...current, ...GLOBAL_CONFIG }
  if (JSON.stringify(merged) !== JSON.stringify(current)) {
    writeFileSync(file, stringify(merged))
    console.log('ddev global config written (router and ssh-agent omitted)')
  }
}

export async function stageSandboxAssets(): Promise<void> {
  const tools = toolsDir()
  await mkdir(tools, { recursive: true })

  for (const name of sandboxToolNames('asset')) {
    const content = await readSandboxAsset(name)
    if (content.subarray(0, 2).toString() !== '#!') {
      throw new Error(`sandbox asset ${name} is corrupted (missing #! header)`)
    }
    const dest = join(tools, name)
    writeFileSync(dest, content)
    chmodSync(dest, 0o755)
  }
}

export async function stageOpencode(tools: string, arch: string): Promise<void> {
  await mkdir(tools, { recursive: true })
  const opencode = join(tools, 'opencode')
  const versionFile = `${opencode}.version`
  const staged = existsSync(opencode) && existsSync(versionFile) ? readFileSync(versionFile, 'utf8') : null
  if (staged === OPENCODE_VERSION) return
  const target = arch === 'arm64' ? 'arm64' : 'x64'
  const url = `https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-${target}.tar.gz`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`opencode ${OPENCODE_VERSION} download failed: HTTP ${res.status}`)
  const archive = Buffer.from(await res.arrayBuffer())
  const sha256 = createHash('sha256').update(archive).digest('hex')
  if (sha256 !== OPENCODE_SHA256[target]) {
    throw new Error(`opencode ${OPENCODE_VERSION} archive for linux-${target} has checksum ${sha256}, expected ${OPENCODE_SHA256[target]}`)
  }
  const dir = await mkdtemp(join(tools, '.opencode-'))
  try {
    await execa('tar', ['-xzf', '-', '-C', dir, 'opencode'], { input: archive })
    chmodSync(join(dir, 'opencode'), 0o755)
    // A new inode instead of overwriting: running sandboxes keep their bind-mounted binary until restart.
    await rename(join(dir, 'opencode'), opencode)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
  writeFileSync(versionFile, OPENCODE_VERSION)
  console.log(`opencode ${OPENCODE_VERSION} staged into`, opencode)
}

async function stageSandboxBinaries(): Promise<void> {
  const tools = toolsDir()
  await mkdir(tools, { recursive: true })
  // Writing into a binary a sandbox is running fails with ETXTBSY; a new inode leaves it alone.
  for (const name of sandboxToolNames('image')) {
    const dest = join(tools, name)
    await copyFile(join(SANDBOX_BIN_DIR, name), `${dest}.tmp`)
    chmodSync(`${dest}.tmp`, 0o755)
    await rename(`${dest}.tmp`, dest)
  }
}
