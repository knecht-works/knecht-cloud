import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { execa, type Options } from 'execa'
import { toSandboxProcess, type SandboxProcess } from '#server/daemon/sandbox-process'
import { BRIDGE_HOST, writeBridgeCredentialHelper } from '#server/utils/agent-bridge'
import { AGENT_BROWSER_DOCKERFILE } from '#server/utils/agent-browser'
import { ddevErrorLine } from '#server/utils/ddev-error'
import { dataDir, PACKAGE_CACHE_VOLUME, sessionSandboxName, sessionCheckoutDir, toolsDir } from '#server/utils/storage'

export const WEB_PROJECT_DIR = '/var/www/html'

// ddev merges override files in name order, last wins: `zzz-` puts Knecht's
// overrides after anything the repo commits itself.
export const KNECHT_CONFIG_FILE = 'config.zzz-knecht.yaml'

const KNECHT_STATE_DIR = `${WEB_PROJECT_DIR}/.knecht`

const INGRESS_NETWORK = 'knecht-ingress'

function sessionNetwork(sessionId: number): string {
  return `ddev-${sessionSandboxName(sessionId)}_default`
}

let ownContainer: Promise<string | null> | undefined
// Null outside a container (tests); dev and production both run Knecht in one.
export function knechtContainer(): Promise<string | null> {
  ownContainer ??= execa('docker', ['inspect', hostname()]).then(() => hostname(), () => null)
  return ownContainer
}

export function webContainerName(sessionId: number): string {
  return `ddev-${sessionSandboxName(sessionId)}-web`
}

export function serviceContainerName(sessionId: number, service: string): string {
  return `ddev-${sessionSandboxName(sessionId)}-${service}`
}

export async function listRunServices(sessionId: number, { stopped = false } = {}): Promise<string[]> {
  try {
    const { stdout } = await execa('docker', [
      'ps', ...(stopped ? ['-a'] : []), '--filter', `label=com.ddev.site-name=${sessionSandboxName(sessionId)}`,
      '--format', '{{.Label "com.docker.compose.service"}}',
    ])
    const services = [...new Set(stdout.split('\n').map(s => s.trim()).filter(Boolean))]
    return services.sort((a, b) => (a === 'web' ? -1 : b === 'web' ? 1 : a.localeCompare(b)))
  }
  catch {
    return []
  }
}

export async function serviceLogs(sessionId: number, service: string, lines: number | 'all'): Promise<string> {
  const { all } = await execa('docker', ['logs', '--tail', String(lines), serviceContainerName(sessionId, service)], { all: true, reject: false })
  return all ?? ''
}

// Must match EXEC_WRAPPER.
export async function resolveContainerUser(container: string): Promise<{ uid: number, gid: number, user: string, home: string }> {
  const uid = process.getuid?.() ?? 1000
  const gid = process.getgid?.() ?? 1000
  try {
    const { stdout } = await execa('docker', ['exec', container, 'getent', 'passwd', String(uid)])
    const fields = stdout.trim().split(':')
    return { uid, gid, user: fields[0] || 'web', home: fields[5] || '/tmp' }
  }
  catch {
    return { uid, gid, user: 'web', home: '/tmp' }
  }
}

let ddevWarm: Promise<void> = Promise.resolve()

// Pulls the images of a new ddev version and seeds the ddev-global-cache
// volume, whose first-time setup is not safe under parallel project starts.
export function warmUpDdev(): Promise<void> {
  ddevWarm = runDdevWarmUp().catch(e => console.error('ddev warm-up failed:', (e as Error).message))
  return ddevWarm
}

async function runDdevWarmUp(): Promise<void> {
  const { stdout: version } = await execa('ddev', ['--version'], { env: DDEV_ENV })
  const marker = join(dataDir(), 'ddev-warmed')
  if (existsSync(marker) && readFileSync(marker, 'utf8') === version) return
  // Under the data dir: the host daemon resolves the project's bind mount by this path.
  const dir = join(dataDir(), 'ddev-warmup')
  mkdirSync(join(dir, 'public'), { recursive: true })
  writeFileSync(join(dir, 'public', 'index.php'), '<?php echo "knecht-warmup";')
  const options = { cwd: dir, env: DDEV_ENV }
  try {
    await execa('ddev', ['config', '--project-type=php', '--docroot=public', '--project-name=knecht-warmup'], options)
    await execa('ddev', ['start', '-y'], options)
  }
  finally {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', 'knecht-warmup'], options).catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
  writeFileSync(marker, version)
  console.log(`ddev warmed up (${version})`)
}

export const SANDBOX_BINARIES = ['knecht-forward', 'knecht-run']

let toolsStaged: Promise<unknown> = Promise.resolve()

// A container keeps the binaries it was created with, so one started too early runs the previous version's.
export function holdStartsFor(staging: Promise<unknown>): void {
  toolsStaged = staging
}

// When what a container is created with last changed, once this start of Knecht has settled it.
export async function toolsChangedAt(): Promise<Date> {
  await Promise.all([ddevWarm, toolsStaged])
  const times = [join(dataDir(), 'ddev-warmed'), ...['opencode.version', ...SANDBOX_BINARIES].map(name => join(toolsDir(), name))]
    .map(file => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0)
  return new Date(Math.max(...times))
}

let webImage: Promise<string> | undefined

// The base of ddev's web image, already pulled by the warm-up.
export function ddevWebImage(): Promise<string> {
  webImage ??= ddevWarm
    .then(() => execa('ddev', ['version', '-j'], { env: DDEV_ENV }))
    .then(({ stdout }) => {
      const image = (JSON.parse(stdout) as { raw?: { web?: string } }).raw?.web
      if (!image) throw new Error('`ddev version -j` names no web image')
      return image
    })
    .catch((e: unknown) => {
      webImage = undefined
      throw e
    })
  return webImage
}

export const SHARED_WEB_IMAGE_REPO = 'knecht-web'

async function sharedWebImageSource(): Promise<{ image: string, dockerfile: string }> {
  const base = await ddevWebImage()
  const dockerfile = `FROM ${base}\n${AGENT_BROWSER_DOCKERFILE}`
  const hash = createHash('sha256').update(dockerfile).digest('hex').slice(0, 12)
  return { image: `${SHARED_WEB_IMAGE_REPO}:${base.split(':').at(-1)}-${hash}`, dockerfile }
}

// ddev's web image plus the agent's browser, which every preview builds its own image on.
export async function sharedWebImage(): Promise<string> {
  return (await sharedWebImageSource()).image
}

function imageExists(image: string): Promise<boolean> {
  return execa('docker', ['image', 'inspect', image]).then(() => true, () => false)
}

let sharedWebImageBuild: Promise<void> | undefined

// Only a running build is remembered: a failed one is retried, and a pruned image is built again.
export function ensureSharedWebImage(): Promise<void> {
  sharedWebImageBuild ??= (async () => {
    const { image, dockerfile } = await sharedWebImageSource()
    if (!await imageExists(image)) await execa('docker', ['build', '-t', image, '-'], { input: dockerfile })
  })().finally(() => {
    sharedWebImageBuild = undefined
  })
  return sharedWebImageBuild
}

const SHARED_WEB_IMAGE_LINE = new RegExp(`^webimage: (${SHARED_WEB_IMAGE_REPO}:.*)$`, 'm')

function stackConfig(sessionId: number): { path: string, config: string, webImage?: string } {
  const path = join(sessionCheckoutDir(sessionId), '.ddev', KNECHT_CONFIG_FILE)
  const config = existsSync(path) ? readFileSync(path, 'utf8') : ''
  return { path, config, webImage: SHARED_WEB_IMAGE_LINE.exec(config)?.[1] }
}

// The shared image a stack was last started on; none for a project with its own web image.
export function stackWebImage(sessionId: number): string | undefined {
  return stackConfig(sessionId).webImage
}

// A stack started again after an update still names the previous image, which the cleanup may have removed.
async function prepareSharedWebImage(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const { path, config, webImage } = stackConfig(sessionId)
  if (!webImage) return
  const image = await sharedWebImage()
  if (!await imageExists(image)) log(`\n▶ Building the web image all previews share (only once)\n`)
  signal?.throwIfAborted()
  const build = ensureSharedWebImage()
  await Promise.race(signal ? [build, once(signal, 'abort')] : [build])
  signal?.throwIfAborted()
  const current = config.replace(SHARED_WEB_IMAGE_LINE, `webimage: ${image}`)
  if (current !== config) writeFileSync(path, current)
}

let defaultDatabase: Promise<string> | undefined

// What ddev runs for a config without a `database:` entry, as `type:version`.
export function ddevDefaultDatabase(): Promise<string> {
  defaultDatabase ??= ddevWarm
    .then(() => execa('ddev', ['version', '-j'], { env: DDEV_ENV }))
    .then(({ stdout }) => {
      const image = (JSON.parse(stdout) as { raw?: { db?: string } }).raw?.db ?? ''
      const match = /ddev-dbserver-(mariadb|mysql)-([\d.]+):/.exec(image)
      if (!match) throw new Error('`ddev version -j` names no db image')
      return `${match[1]}:${match[2]}`
    })
    .catch((e: unknown) => {
      defaultDatabase = undefined
      throw e
    })
  return defaultDatabase
}

let packageCache: Promise<void> | undefined

// Docker creates a volume root-owned, but the web and workspace containers run as the host uid.
export function ensurePackageCache(): Promise<void> {
  packageCache ??= (async () => {
    await execa('docker', ['volume', 'create', PACKAGE_CACHE_VOLUME])
    await execa('docker', [
      'run', '--rm', '--user', '0:0', '--entrypoint', 'chmod',
      '-v', `${PACKAGE_CACHE_VOLUME}:/cache`,
      await ddevWebImage(),
      '1777', '/cache',
    ])
  })().catch((e: unknown) => {
    packageCache = undefined
    throw e
  })
  return packageCache
}

// A cancelled start leaves a half-built stack: the caller stops it.
export async function startEnvStack(sessionId: number, log: (text: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
  await Promise.all([ddevWarm, toolsStaged])
  await ensurePackageCache()
  signal?.throwIfAborted()
  await prepareSharedWebImage(sessionId, log, signal)
  forgetPreview(sessionId)
  const child = execDdev(sessionId, ['start', '-y'], { reject: false, cancelSignal: signal })
  child.stdout?.on('data', (d: Buffer) => log(d.toString()))
  child.stderr?.on('data', (d: Buffer) => log(d.toString()))
  const { exitCode, stderr } = await child
  signal?.throwIfAborted()
  if (exitCode !== 0) throw new Error(`ddev start exited with code ${exitCode}: ${ddevErrorLine(String(stderr))}`)
  await wireNetworks(sessionId)
}

// When a stack that still runs as `ddev start` left it was created. Null when any part is missing, down or unhealthy.
export async function intactStackCreatedAt(sessionId: number): Promise<Date | null> {
  const project = `ddev-${sessionSandboxName(sessionId)}`
  const definition = join(sessionCheckoutDir(sessionId), '.ddev', '.ddev-docker-compose-full.yaml')
  try {
    const [expected, found] = await Promise.all([
      execa('docker', ['compose', '-f', definition, 'config', '--services'], { timeout: 10_000 }),
      execa('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`]),
    ])
    const { stdout } = await execa('docker', ['inspect', ...found.stdout.split('\n').filter(Boolean)])
    return intactSince(expected.stdout.split('\n').filter(Boolean), JSON.parse(stdout) as StackContainer[])
  }
  catch {
    return null
  }
}

export interface StackContainer {
  Created: string
  State: { Status: string, Health?: { Status: string } }
  Config: { Labels: Record<string, string> }
  NetworkSettings: { Networks: Record<string, unknown> }
}

export function intactSince(services: string[], containers: StackContainer[]): Date | null {
  const service = (c: StackContainer) => c.Config.Labels['com.docker.compose.service']
  const web = containers.find(c => service(c) === 'web')
  // wireNetworks takes it off this network right after the start, so one still on it was cut short in between.
  if (!web || 'ddev_default' in web.NetworkSettings.Networks) return null
  if (!services.every(name => containers.some(c => service(c) === name))) return null
  if (!containers.every(c => c.State.Status === 'running' && (c.State.Health?.Status ?? 'healthy') === 'healthy')) return null
  // Tools and work live in the web container, and a start can leave an add-on's as it is.
  return new Date(web.Created)
}

export async function mountPresent(container: string, dest: string): Promise<boolean> {
  try {
    const { stdout } = await execa('docker', [
      'inspect', '-f', '{{range .Mounts}}{{.Destination}}{{"\\n"}}{{end}}', container,
    ])
    return stdout.split('\n').includes(dest)
  }
  catch {
    return false
  }
}

export async function envStackRunning(sessionId: number): Promise<boolean> {
  try {
    const { stdout } = await execa('docker', ['inspect', '-f', '{{.State.Running}}', webContainerName(sessionId)])
    return stdout.trim() === 'true'
  }
  catch {
    return false
  }
}

// ddev's registry can lag reality; removing the labelled containers equals `ddev stop`.
export async function stopEnvStack(sessionId: number): Promise<void> {
  forgetPreview(sessionId)
  await detachKnecht(sessionId)
  try {
    await execa('ddev', ['stop', sessionSandboxName(sessionId)], { env: DDEV_ENV })
  }
  catch {
    await removeLabelledContainers(sessionId)
  }
}

export async function removeEnvStack(sessionId: number): Promise<void> {
  forgetPreview(sessionId)
  await detachKnecht(sessionId)
  try {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', sessionSandboxName(sessionId)], { env: DDEV_ENV })
  }
  catch {
    // Not a registered project.
  }
  await removeLabelledContainers(sessionId)
  try {
    // The database and cache volumes carry only the compose label.
    const lists = await Promise.all([`com.ddev.site-name=${sessionSandboxName(sessionId)}`, `com.docker.compose.project=ddev-${sessionSandboxName(sessionId)}`]
      .map(label => execa('docker', ['volume', 'ls', '-q', '--filter', `label=${label}`])))
    const volumes = [...new Set(lists.flatMap(l => l.stdout.split('\n')).map(v => v.trim()).filter(Boolean))]
    if (volumes.length) await execa('docker', ['volume', 'rm', '-f', ...volumes])
  }
  catch {
    // Nothing left.
  }
}

async function removeLabelledContainers(sessionId: number): Promise<void> {
  try {
    const { stdout } = await execa('docker', ['ps', '-aq', '--filter', `label=com.ddev.site-name=${sessionSandboxName(sessionId)}`])
    const ids = stdout.split('\n').map(v => v.trim()).filter(Boolean)
    if (ids.length) await execa('docker', ['rm', '-f', ...ids])
  }
  catch {
    // Nothing left.
  }
}

// GitHub runners export XDG_CONFIG_HOME and ddev honors it for its global
// config dir; unsetting it pins every ddev call to ~/.ddev.
export const DDEV_ENV = { DDEV_NONINTERACTIVE: 'true', NO_COLOR: '1', XDG_CONFIG_HOME: undefined }

function execDdev(sessionId: number, args: string[], options?: Options) {
  return execa('ddev', args, {
    cwd: sessionCheckoutDir(sessionId),
    ...options,
    env: { ...DDEV_ENV, ...(options?.env as Record<string, string> | undefined) },
  })
}

// `docker exec -u <uid>` does no passwd lookup, so HOME/USER are derived here.
const EXEC_WRAPPER = 'HOME="$(getent passwd "$(id -u)" | cut -d: -f6)"; [ -n "$HOME" ] || HOME=/tmp; '
  + 'USER="$(id -un 2>/dev/null || echo web)"; export HOME USER; exec "$@"'

// `env` becomes `docker exec -e` so a secret never appears in the command line.
export function execInSandbox(sessionId: number, command: string[], options?: Options, env?: Record<string, string>) {
  if (command[0] === 'ddev') {
    return execDdev(sessionId, command.slice(1), { ...options, env: { ...(options?.env as Record<string, string> | undefined), ...env } })
  }
  return execInContainer(webContainerName(sessionId), command, options, env)
}

export function execInContainer(container: string, command: string[], options?: Options, env?: Record<string, string>) {
  return execa('docker', dockerExecArgs(container, command, env, options?.input === undefined ? [] : ['-i']), options)
}

function execUser(): string {
  return `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
}

function dockerExecArgs(container: string, command: string[], env?: Record<string, string>, flags: string[] = []): string[] {
  return [
    'exec', ...flags, '-u', execUser(),
    '-w', WEB_PROJECT_DIR,
    '-e', `XDG_CONFIG_HOME=${KNECHT_STATE_DIR}`,
    '-e', `XDG_DATA_HOME=${KNECHT_STATE_DIR}/data`,
    '-e', 'NO_COLOR=1',
    ...Object.entries(env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    container,
    '/bin/sh', '-c', EXEC_WRAPPER, 'knecht-exec', ...command,
  ]
}

// `-i` keeps stdin open: the process is a peer that speaks a protocol over stdio.
export function spawnInContainer(container: string, command: string[], env?: Record<string, string>): SandboxProcess {
  return toSandboxProcess(execa('docker', dockerExecArgs(container, command, env, ['-i']), {
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', buffer: false, reject: false,
  }))
}

// Not KNECHT_RUN_ID: the container env already carries that one, for every process.
const RUN_TAG = 'KNECHT_RUN_TAG'

export function runTag(runId: number): Record<string, string> {
  return { [RUN_TAG]: String(runId) }
}

// Matched by environment, not process group: a killed `docker exec` client leaves its
// process tree running, and a step can detach from the group. A zombie's environ reads empty.
export const STOP_TAGGED_SCRIPT = [
  'pids() { for d in /proc/[0-9]*; do tr \'\\0\' \'\\n\' 2>/dev/null < "$d/environ" | grep -qxF "$1" && echo "${d#/proc/}"; done; }',
  'for sig in TERM KILL; do',
  '  p=$(pids "$1"); [ -z "$p" ] && exit 0',
  '  kill -$sig $p 2>/dev/null',
  '  i=0; while [ $i -lt 25 ]; do sleep 0.2; [ -z "$(pids "$1")" ] && exit 0; i=$((i+1)); done',
  'done',
  'exit 3',
].join('\n')

// False only when a process survived SIGKILL; a container that is not running has none.
// Not as root: Docker drops CAP_SYS_PTRACE, so root cannot read another user's environ.
export async function stopTaggedProcesses(container: string, runId: number): Promise<boolean> {
  const { exitCode } = await execa('docker', [
    'exec', '-u', execUser(), container, '/bin/sh', '-c', STOP_TAGGED_SCRIPT, 'knecht-stop', `${RUN_TAG}=${runId}`,
  ], { reject: false })
  return exitCode !== 3
}

export async function copyIntoContainer(container: string, file: string, dest: string): Promise<void> {
  await execa('docker', ['cp', file, `${container}:${dest}`])
}

const STREAM_TAIL_CHARS = 128 * 1024

export function streamInSandbox(sessionId: number, command: string[], log: (text: string) => void, env?: Record<string, string>, signal?: AbortSignal): Promise<{ code: number, tail: string }> {
  return streamOutput(execInSandbox(sessionId, command, { reject: false, buffer: false, cancelSignal: signal }, env), log)
}

export function streamInContainer(container: string, command: string[], log: (text: string) => void, env?: Record<string, string>, signal?: AbortSignal): Promise<{ code: number, tail: string }> {
  return streamOutput(execInContainer(container, command, { reject: false, buffer: false, cancelSignal: signal }, env), log)
}

function streamOutput(sub: ReturnType<typeof execa>, log: (text: string) => void): Promise<{ code: number, tail: string }> {
  const chunks: string[] = []
  let size = 0
  const capture = (d: Buffer) => {
    const text = d.toString()
    log(text)
    chunks.push(text)
    size += text.length
    while (size > STREAM_TAIL_CHARS && chunks.length > 1) {
      size -= chunks.shift()!.length
    }
  }
  sub.stdout?.on('data', capture)
  sub.stderr?.on('data', capture)
  return sub.then(r => ({ code: r.exitCode ?? 1, tail: chunks.join('').slice(-STREAM_TAIL_CHARS) }))
}

// By IP, not container name: a host process has no container DNS.
const envCache = new Map<number, { ips: Map<string, string>, exposed?: Promise<ExposedPort[]> }>()

function sessionCache(sessionId: number) {
  let entry = envCache.get(sessionId)
  if (!entry) envCache.set(sessionId, entry = { ips: new Map() })
  return entry
}

export async function resolveContainerIp(sessionId: number, container: string, network = sessionNetwork(sessionId)): Promise<string | null> {
  const { ips } = sessionCache(sessionId)
  const cached = ips.get(container)
  if (cached) return cached
  try {
    const { stdout } = await execa('docker', [
      'inspect', '-f',
      `{{with index .NetworkSettings.Networks "${network}"}}{{.IPAddress}}{{end}}`,
      container,
    ])
    const ip = stdout.trim()
    // Docker 29 prints "invalid IP" for a container that is created but not running yet.
    if (!isIP(ip)) return null
    ips.set(container, ip)
    return ip
  }
  catch {
    return null
  }
}

export function resolvePreview(sessionId: number): Promise<string | null> {
  return resolveContainerIp(sessionId, webContainerName(sessionId))
}

export function forgetPreview(sessionId: number): void {
  envCache.delete(sessionId)
}

export interface ExposedPort { service: string, container: string, port: number }

// The ports a container publishes through ddev's router, which Knecht replaces.
export function exposedPorts(sessionId: number): Promise<ExposedPort[]> {
  const entry = sessionCache(sessionId)
  // Nothing found means the stack is not up yet: ask again next time.
  entry.exposed ??= discoverExposedPorts(sessionId).catch(() => []).then((found) => {
    if (!found.length) entry.exposed = undefined
    return found
  })
  return entry.exposed
}

async function discoverExposedPorts(sessionId: number): Promise<ExposedPort[]> {
  const { stdout } = await execa('docker', [
    'ps', '--filter', `label=com.ddev.site-name=${sessionSandboxName(sessionId)}`,
    '--format', '{{.Names}} {{.Label "com.docker.compose.service"}}',
  ])
  const found: ExposedPort[] = []
  for (const line of stdout.split('\n').filter(Boolean)) {
    const [container = '', service = ''] = line.trim().split(' ')
    const { stdout: env } = await execa('docker', ['inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', container])
    found.push(...parseExposeEnv(env).map(port => ({ service, container, port })))
  }
  return found
}

export function parseExposeEnv(env: string): number[] {
  const ports = new Set<number>()
  for (const line of env.split('\n')) {
    const match = /^HTTPS?_EXPOSE=(.*)$/.exec(line.trim())
    for (const pair of match?.[1]?.split(',') ?? []) {
      const port = Number(pair.split(':')[1])
      if (Number.isInteger(port) && port > 0) ports.add(port)
    }
  }
  return [...ports]
}

// Any network shared between runs lets them reach each other; old overrides still join knecht-ingress.
export async function wireNetworks(sessionId: number): Promise<void> {
  // A request during the start may have looked up the old containers.
  forgetPreview(sessionId)
  const name = sessionSandboxName(sessionId)
  for (const container of [webContainerName(sessionId), `ddev-${name}-db`]) {
    for (const network of ['ddev_default', INGRESS_NETWORK]) {
      await execa('docker', ['network', 'disconnect', network, container]).catch(() => {})
    }
  }
  await attachBridgeHost(sessionId)
  await writeBridgeCredentialHelper(sessionCheckoutDir(sessionId), sessionId).catch(() => {})
}

async function attachBridgeHost(sessionId: number): Promise<void> {
  await attachKnecht(sessionNetwork(sessionId))
}

// Docker otherwise picks the default gateway by network name: a session network
// sorting before Knecht's own reroutes its replies and drops every open dashboard connection.
export async function attachKnecht(network: string): Promise<void> {
  const self = await knechtContainer()
  if (self) await execa('docker', ['network', 'connect', '--alias', BRIDGE_HOST, '--gw-priority', '-1', network, self]).catch(() => {})
}

// An attached Knecht keeps ddev from removing the session network on stop.
async function detachKnecht(sessionId: number): Promise<void> {
  const self = await knechtContainer()
  if (self) await execa('docker', ['network', 'disconnect', sessionNetwork(sessionId), self]).catch(() => {})
}
