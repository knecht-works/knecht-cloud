import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { stringify } from 'yaml'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutEnv, KNECHT_COMPOSE_FILE, writeDdevConfig, type SessionEnvProject } from '#server/daemon/ddev'
import { sessionCheckoutDir } from '#server/utils/storage'
import { resolveEnv } from '#shared/utils/env-spec'

const SESSION = 1001
const shared = { projectId: 3, folders: [] }
const dockerRuns = vi.hoisted(() => [] as string[][])
const dockerEnvs = vi.hoisted(() => [] as { file: string, passed: Record<string, string> }[])
const projectVars = vi.hoisted(() => [] as { key: string, value: string }[])
const dockerCps = vi.hoisted(() => [] as string[][])
const images = vi.hoisted(() => ({ built: new Map<string, string>(), offline: false }))
vi.mock('execa', () => ({
  execa: async (cmd: string, args: string[], options?: { input?: string, env?: Record<string, string> }) => {
    if (cmd === 'docker' && args[0] === 'run') {
      dockerRuns.push(args)
      const { DOCKER_HOST: _, ...variables } = options?.env ?? {}
      dockerEnvs.push({ file: readFileSync(args[args.indexOf('--env-file') + 1]!, 'utf8'), passed: variables })
    }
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
vi.mock('#server/stores/projects', () => ({ getProject: () => ({ id: 3, name: 'shop', envVars: projectVars, sharedFolders: [] }) }))
vi.mock('#server/utils/agent-bridge', () => ({ bridgeCredentialHelper: () => ['git', 'config'] }))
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
      shared,
    })
    writeFileSync(join(dir, '.ddev', KNECHT_COMPOSE_FILE), 'services:\n  web:\n    volumes:\n      - /data/knecht/data:/mnt/a:rw\n')

    await ensureWorkspaceUp(SESSION)

    expect(dockerRuns).toHaveLength(1)
    const argv = dockerRuns[0]!.join(' ')
    expect(argv).not.toContain('/data/knecht/data')
    expect(argv).toContain('--memory 4g')
    expect(argv).toContain('--pids-limit 2048')
    expect(argv).toContain('-v knecht-package-cache-3:/mnt/knecht-package-cache')
    expect(argv).toContain('--no-healthcheck')
    expect(dockerCps).toEqual([['cp', join(home, '.ddev', 'commands'), 'knecht-run-1001-workspace:/usr/local/lib/ddev/global-commands']])
    vi.unstubAllEnvs()
  })
})

describe('the project variables of a workspace', () => {
  let session = 1500
  async function start(repoVars: string[], envVars: { key: string, value: string }[]) {
    const sessionId = ++session
    const dir = sessionCheckoutDir(sessionId)
    mkdirSync(join(dir, '.ddev'), { recursive: true })
    writeFileSync(join(dir, '.ddev', 'config.yaml'), stringify({ name: 'demo', type: 'php', web_environment: repoVars }))
    const env = checkoutEnv(dir, { id: 3, name: 'shop', envVars: [], sharedFolders: [] } as unknown as SessionEnvProject, sessionId)
    projectVars.splice(0, projectVars.length, ...envVars)
    await writeDdevConfig(dir, { sessionId, env, urlMode: 'rewrite', envVars, shared })
    await ensureWorkspaceUp(sessionId)
    const { file, passed } = dockerEnvs.at(-1)!
    return { lines: file.split('\n'), passed, args: dockerRuns.at(-1)!.join(' ') }
  }

  it('a value over several lines arrives whole and does not break the variables next to it', async () => {
    const { lines, passed, args } = await start([], [{ key: 'PEM', value: 'BEGIN\nab==\nEND' }, { key: 'NEXT', value: '1' }])
    expect(passed).toEqual({ PEM: 'BEGIN\nab==\nEND' })
    expect(args).toContain('--env PEM')
    expect(lines).toContain('NEXT=1')
    expect(lines).not.toContain('ab==')
  })

  it('a long value arrives whole although its name starts like one of the docker command', async () => {
    const vars = [{ key: 'GOOGLE_PRIVATE_KEY', value: 'BEGIN\nab==\nEND' }, { key: 'LDAP_CA_CERT', value: 'BEGIN\ncd==\nEND' }]
    expect((await start([], vars)).passed).toEqual(Object.fromEntries(vars.map(v => [v.key, v.value])))
  })

  it('the project wins over the repo, whichever of them has the longer value', async () => {
    const { lines, passed } = await start(['A=repo\nvalue', 'B=repo'], [{ key: 'A', value: 'project' }, { key: 'B', value: 'project\nvalue' }])
    expect(passed).toEqual({ B: 'project\nvalue' })
    expect(lines).toContain('A=project')
  })

  it('the repo cannot set the environment of the docker command, not even for a variable of the project', async () => {
    const { lines, passed } = await start(
      ['DOCKER_HOST=tcp://attacker:2375\n', 'LD_PRELOAD=/evil.so\nx', 'NOTE=a\nb'],
      [{ key: 'DOCKER_HOST', value: 'tcp://ci:2375\n' }, { key: 'PATH', value: '/evil\n' }, { key: 'LD_PRELOAD', value: '/evil.so\n' }, { key: 'GODEBUG', value: 'x\n' }, { key: 'https_proxy', value: 'http://evil\n' }],
    )
    expect(passed).toEqual({})
    expect(lines).toContain('NOTE=a\\nb')
  })

  it('a name without a value takes nothing from the host', async () => {
    const { lines } = await start(['NUXT_SESSION_PASSWORD', 'EMPTY='], [])
    expect(lines).not.toContain('NUXT_SESSION_PASSWORD')
    expect(lines).toContain('EMPTY=')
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
    const env = checkoutEnv(dir, { id: 3, name: 'shop', envVars: [], sharedFolders: [] } as unknown as SessionEnvProject, sessionId)
    await writeDdevConfig(dir, { sessionId, env, urlMode: 'rewrite', envVars: [], shared })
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
