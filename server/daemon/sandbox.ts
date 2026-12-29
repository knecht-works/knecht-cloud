import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { execa, type Options } from 'execa'
import { SESSION_LABEL, startDockerGuard } from '#server/daemon/docker-guard'
import { imageNames } from '#server/daemon/docker-guard-build'
import { toSandboxProcess, type SandboxProcess } from '#server/daemon/sandbox-process'
import { BRIDGE_HOST, bridgeCredentialHelper } from '#server/utils/agent-bridge'
import { AGENT_BROWSER_DOCKERFILE } from '#server/utils/agent-browser'
import { readConfined, writeConfined } from '#server/utils/confined-fs'
import { ddevErrorLine } from '#server/utils/ddev-error'
import { dataDir, packageCacheVolume, projectSharedDir, sessionSandboxName, sessionCheckoutDir, toolsDir } from '#server/utils/storage'
import { getSessionRow } from '#server/stores/sessions'

export const WEB_PROJECT_DIR = '/var/www/html'

// ddev merges override files in name order, last wins: `zzz-` puts Knecht's
// overrides after anything the repo commits itself.
export const KNECHT_CONFIG_FILE = 'config.zzz-knecht.yaml'

const DDEV_PIDS_LIMIT = 1024
const DDEV_MEM_LIMIT = '4g'

const KNECHT_STATE_DIR = `${WEB_PROJECT_DIR}/.knecht`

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

const SHARED_WEB_IMAGE_LINE = new RegExp(`^webimage: ${SHARED_WEB_IMAGE_REPO}:.*$`, 'm')

// A stack started again after an update still names the previous image, which the cleanup may have removed.
async function prepareSharedWebImage(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const path = join('.ddev', KNECHT_CONFIG_FILE)
  const config = readConfined(sessionCheckoutDir(sessionId), path)?.toString('utf8') ?? ''
  if (!SHARED_WEB_IMAGE_LINE.test(config)) return
  const image = await sharedWebImage()
  if (!await imageExists(image)) log(`\n▶ Building the web image all previews share (only once)\n`)
  signal?.throwIfAborted()
  const build = ensureSharedWebImage()
  await Promise.race(signal ? [build, once(signal, 'abort')] : [build])
  signal?.throwIfAborted()
  const current = config.replace(SHARED_WEB_IMAGE_LINE, `webimage: ${image}`)
  if (current !== config) writeConfined(sessionCheckoutDir(sessionId), path, current)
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

const packageCaches = new Map<string, Promise<void>>()

// Docker creates a volume root-owned, but the web and workspace containers run as the host uid.
export function ensurePackageCache(projectId: number): Promise<void> {
  const volume = packageCacheVolume(projectId)
  const cache = packageCaches.get(volume) ?? (async () => {
    await execa('docker', ['volume', 'create', volume])
    await execa('docker', [
      'run', '--rm', '--user', '0:0', '--entrypoint', 'chmod',
      '-v', `${volume}:/cache`,
      await ddevWebImage(),
      '1777', '/cache',
    ])
  })().catch((e: unknown) => {
    packageCaches.delete(volume)
    throw e
  })
  packageCaches.set(volume, cache)
  return cache
}

// What an environment had to start without, from the log of its start.
export function leftOutOfEnv(log: string): string[] {
  return [...new Set(log.split('\n').filter(line => line.startsWith('Left out ')))]
}

// Whatever starts containers for a session does it through the Docker socket this hands out.
export async function withDockerGuard<T>(sessionId: number, log: (text: string) => void, use: (socket: string) => Promise<T>): Promise<T> {
  const projectId = getSessionRow(sessionId)?.projectId
  if (!projectId) throw new Error(`Session ${sessionId} no longer exists`)
  const socket = join(dataDir(), 'guard', randomBytes(4).toString('hex'))
  const close = await startDockerGuard({
    name: sessionSandboxName(sessionId),
    checkout: sessionCheckoutDir(sessionId),
    shared: projectSharedDir(projectId),
    tools: toolsDir(),
    packageCache: packageCacheVolume(projectId),
    note: text => log(`\n${text}\n`),
  }, socket)
  try {
    return await use(socket)
  }
  finally {
    close()
  }
}

const DDEV_START = `
mkdir -p "$HOME/.ddev"
printf '%s' "$DDEV_GLOBAL_CONFIG" > "$HOME/.ddev/global_config.yaml"
exec ddev start -y`

// ddev reads and writes the paths that the files of the session name, and runs the `exec-host` hooks of the repo. So it
// gets a container with nothing but the checkout and the guarded Docker.
async function runDdevStart(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const self = await knechtContainer()
  if (!self) throw new Error('Knecht has to run in its container to start environments')
  const { stdout: image } = await execa('docker', ['inspect', '-f', '{{.Image}}', self])
  const checkout = sessionCheckoutDir(sessionId)
  const container = `${sessionSandboxName(sessionId)}-ddev`
  const globalConfig = join(homedir(), '.ddev', 'global_config.yaml')
  await execa('docker', ['rm', '-f', container], { reject: false })
  const { exitCode, stderr } = await withDockerGuard(sessionId, log, async (socket) => {
    const child = execa('docker', [
      'run', '--rm', '--init', '--name', container, '--user', execUser(),
      '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'none',
      '--memory', DDEV_MEM_LIMIT, '--pids-limit', String(DDEV_PIDS_LIMIT),
      '--tmpfs', '/tmp:exec', '--tmpfs', '/home/node:mode=1777',
      '--mount', `type=bind,src=${socket},dst=/var/run/docker.sock`,
      '--mount', `type=bind,src=${checkout},dst=${checkout}`, '--workdir', checkout,
      '-e', 'HOME=/home/node', '-e', 'USER=node', '-e', 'DDEV_NONINTERACTIVE=true', '-e', 'NO_COLOR=1', '-e', 'DDEV_GLOBAL_CONFIG',
      // Docker signs in to the registry itself then, as this container has no network to do it.
      '-e', 'BUILDKIT_NO_CLIENT_TOKEN=1',
      '--entrypoint', 'sh', image.trim(), '-c', DDEV_START,
    ], {
      reject: false,
      cancelSignal: signal,
      env: { DDEV_GLOBAL_CONFIG: existsSync(globalConfig) ? readFileSync(globalConfig, 'utf8') : '' },
    })
    child.stdout.on('data', (d: Buffer) => log(d.toString()))
    child.stderr.on('data', (d: Buffer) => log(d.toString()))
    const result = await child
    if (signal?.aborted) await execa('docker', ['rm', '-f', container], { reject: false })
    return result
  })
  signal?.throwIfAborted()
  if (exitCode !== 0) throw new Error(`ddev start exited with code ${exitCode}: ${ddevErrorLine(String(stderr))}`)
}

// A cancelled start leaves a half-built stack: the caller stops it.
export async function startEnvStack(sessionId: number, log: (text: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
  const session = getSessionRow(sessionId)
  await ddevWarm
  if (session) await ensurePackageCache(session.projectId)
  signal?.throwIfAborted()
  await prepareSharedWebImage(sessionId, log, signal)
  forgetPreview(sessionId)
  await runDdevStart(sessionId, log, signal)
  await attachBridgeHost(sessionId)
  await execInSandbox(sessionId, bridgeCredentialHelper(sessionId), { reject: false })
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

export async function stopEnvStack(sessionId: number): Promise<void> {
  forgetPreview(sessionId)
  await detachKnecht(sessionId)
  // A database needs the time to write everything to its files.
  await removeLabelled(sessionId, ['ps', '-q'], ['stop'])
  await removeContainers(sessionId)
}

export async function removeEnvStack(sessionId: number): Promise<void> {
  forgetPreview(sessionId)
  await detachKnecht(sessionId)
  await removeContainers(sessionId)
  await removeLabelled(sessionId, ['volume', 'ls', '-q'], ['volume', 'rm', '-f'])
  const { stdout } = await execa('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { reject: false })
  const images = (stdout ?? '').split('\n').filter(imageNames(sessionSandboxName(sessionId)).isOwn)
  if (images.length) await execa('docker', ['rmi', '-f', ...images], { reject: false })
}

// ddev would run the hooks of the repo for this.
async function removeContainers(sessionId: number): Promise<void> {
  await removeLabelled(sessionId, ['ps', '-aq'], ['rm', '-fv'])
  // What a hook started by itself has no label of ddev or Compose. Neither has the workspace, which stays.
  const name = sessionSandboxName(sessionId)
  const { stdout } = await execa('docker', ['ps', '-a', '--filter', `label=${SESSION_LABEL}=${name}`, '--format', '{{.Names}}'], { reject: false })
  const others = (stdout ?? '').split('\n').filter(other => other && other !== `${name}-workspace`)
  if (others.length) await execa('docker', ['rm', '-fv', ...others], { reject: false })
  await removeLabelled(sessionId, ['network', 'ls', '-q'], ['network', 'rm'])
}

// ddev labels what it starts, but the volumes carry only the label of Compose.
async function removeLabelled(sessionId: number, list: string[], remove: string[]): Promise<void> {
  const name = sessionSandboxName(sessionId)
  const lists = await Promise.all([`com.ddev.site-name=${name}`, `com.docker.compose.project=ddev-${name}`]
    .map(label => execa('docker', [...list, '--filter', `label=${label}`], { reject: false })))
  const ids = new Set(lists.flatMap(l => l.stdout.split('\n')).filter(Boolean))
  if (ids.size) await execa('docker', [...remove, ...ids], { reject: false })
}

// GitHub runners export XDG_CONFIG_HOME and ddev honors it for its global
// config dir; unsetting it pins every ddev call to ~/.ddev.
export const DDEV_ENV = { DDEV_NONINTERACTIVE: 'true', NO_COLOR: '1', XDG_CONFIG_HOME: undefined }

// `docker exec -u <uid>` does no passwd lookup, so HOME/USER are derived here.
const EXEC_WRAPPER = 'HOME="$(getent passwd "$(id -u)" | cut -d: -f6)"; [ -n "$HOME" ] || HOME=/tmp; '
  + 'USER="$(id -un 2>/dev/null || echo web)"; export HOME USER; exec "$@"'

// `env` becomes `docker exec -e` so a secret never appears in the command line.
export function execInSandbox(sessionId: number, command: string[], options?: Options, env?: Record<string, string>) {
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
