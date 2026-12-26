import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutEnv, KNECHT_COMPOSE_FILE, writeDdevConfig, type SessionEnvProject } from '#server/daemon/ddev'
import { sessionCheckoutDir } from '#server/utils/storage'
import { resolveEnv } from '#shared/utils/env-spec'

const SESSION = 1001
const dockerRuns = vi.hoisted(() => [] as string[][])
const dockerCps = vi.hoisted(() => [] as string[][])
const images = vi.hoisted(() => ({ built: new Map<string, string>(), offline: false }))
vi.mock('execa', () => ({
  execa: async (cmd: string, args: string[], options?: { input?: string }) => {
    if (cmd === 'docker' && args[0] === 'run') dockerRuns.push(args)
    if (cmd === 'docker' && args[0] === 'cp') dockerCps.push(args)
    if (cmd === 'docker' && args[0] === 'inspect') throw new Error('no such container')
    if (cmd === 'docker' && args[0] === 'image' && !images.built.has(args[2]!)) throw new Error('no such image')
    if (cmd === 'docker' && args[0] === 'build') {
      if (images.offline && options!.input!.includes(' n install ')) throw new Error('no network')
      images.built.set(args[2]!, options!.input!)
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  },
}))
vi.mock('#server/stores/sessions', () => ({ getSessionRow: (id: number) => ({ id, projectId: 3 }) }))
vi.mock('#server/stores/projects', () => ({ getProject: () => ({ id: 3, envVars: [], sharedFolders: [] }) }))
vi.mock('#server/utils/agent-bridge', () => ({ writeBridgeCredentialHelper: async () => {} }))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const { ensureWorkspaceUp } = await import('#server/daemon/workspace')

beforeEach(() => {
  dockerRuns.length = 0
  dockerCps.length = 0
  images.built.clear()
  images.offline = false
})

describe('startWorkspace', () => {
  it('takes mounts and limits from Knecht, not from the compose file in the checkout', async () => {
    const home = mkdtempSync(join(tmpdir(), 'knecht-home-'))
    mkdirSync(join(home, '.ddev', 'commands', 'web'), { recursive: true })
    vi.stubEnv('HOME', home)
    const dir = sessionCheckoutDir(SESSION)
    mkdirSync(join(dir, '.ddev'), { recursive: true })
    writeFileSync(join(dir, '.ddev', 'config.yaml'), 'name: demo\ntype: php\n')
    await writeDdevConfig(dir, {
      sessionId: SESSION,
      env: resolveEnv({ source: 'ddev', fields: { hasDb: { value: false, source: '.ddev/config.yaml' } }, warnings: [] }, { phpVersion: null, nodeVersion: null, packageManager: null, database: null, devServer: null, previewPort: null }),
      urlMode: 'rewrite',
      envVars: [],
    })
    writeFileSync(join(dir, '.ddev', KNECHT_COMPOSE_FILE), 'services:\n  web:\n    volumes:\n      - /data/knecht/data:/mnt/a:rw\n')

    await ensureWorkspaceUp(SESSION)

    expect(dockerRuns).toHaveLength(1)
    const argv = dockerRuns[0]!.join(' ')
    expect(argv).not.toContain('/data/knecht/data')
    expect(argv).toContain('--memory 4g')
    expect(argv).toContain('--pids-limit 2048')
    expect(argv).toContain('-v knecht-package-cache:/mnt/knecht-package-cache')
    expect(argv).toContain('--no-healthcheck')
    expect(dockerCps).toEqual([['cp', join(home, '.ddev', 'commands'), 'knecht-run-1001-workspace:/usr/local/lib/ddev/global-commands']])
    vi.unstubAllEnvs()
  })
})

describe('the PHP and Node version of a workspace', () => {
  let session = SESSION
  async function start(files: Record<string, string>) {
    const sessionId = ++session
    const dir = sessionCheckoutDir(sessionId)
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    const env = checkoutEnv(dir, { id: 3, envVars: [], sharedFolders: [] } as unknown as SessionEnvProject)
    await writeDdevConfig(dir, { sessionId, env, urlMode: 'rewrite', envVars: [] })
    let log = ''
    await ensureWorkspaceUp(sessionId, text => log += text)
    return { log, installed: installed(dockerRuns.at(-1)!.at(-2)!) }
  }

  // Everything the image is built from on top of ddev's own.
  function installed(image: string): string {
    const dockerfile = images.built.get(image)
    return dockerfile ? installed(/^FROM (.+)$/m.exec(dockerfile)![1]!) + dockerfile : ''
  }

  it('is the one the repo asks for, installed once for all sessions', async () => {
    const files = { '.nvmrc': '22', 'composer.json': '{"require":{"php":"~8.2.0"}}' }
    const first = await start(files)
    expect(first.installed).toContain('n install --cleanup 22\n')
    expect(first.installed).toContain('update-alternatives --set php /usr/bin/php8.2\n')
    expect(first.log).toContain('Installing Node 22')

    const builds = images.built.size
    const second = await start(files)
    expect(second.installed).toBe(first.installed)
    expect(second.log).toBe('')
    expect(images.built.size).toBe(builds)
  })

  it('shares the Node image between projects on different PHP versions', async () => {
    await start({ '.nvmrc': '22', 'composer.json': '{"require":{"php":"~8.2.0"}}' })
    await start({ '.nvmrc': '22', 'composer.json': '{"require":{"php":"~8.3.0"}}' })
    expect([...images.built.values()].filter(dockerfile => dockerfile.includes('n install'))).toHaveLength(1)
  })

  it('follows a ddev config that writes the Node version with a v', async () => {
    const { installed } = await start({ '.ddev/config.yaml': 'name: demo\ntype: php\nphp_version: "8.4"\nnodejs_version: v22\n' })
    expect(installed).toContain('n install --cleanup v22\n')
  })

  it('is the one of the image when the repo asks for nothing else', async () => {
    const { installed, log } = await start({ '.nvmrc': '24' })
    expect(installed).not.toMatch(/n install|update-alternatives/)
    expect(log).toBe('')
  })

  it('stays the one of the image without network, which the log says, and PHP still changes', async () => {
    images.offline = true
    const { installed, log } = await start({ '.nvmrc': '22', 'composer.json': '{"require":{"php":"~8.2.0"}}' })
    expect(installed).not.toContain('n install')
    expect(installed).toContain('/usr/bin/php8.2')
    expect(log).toContain('Node 22 could not be installed: this session runs on Node 24')
  })

  it('never puts text from the repo into a build that is not a version', async () => {
    const { installed, log } = await start({ '.ddev/config.yaml': 'name: demo\ntype: php\nphp_version: "8.2 && id"\nnodejs_version: "22\\nRUN id"\n' })
    expect(installed).not.toMatch(/\bid$/m)
    expect(log).toContain('this session runs on Node 24')
    expect(log).toContain('this session runs on PHP 8.4')
  })
})
