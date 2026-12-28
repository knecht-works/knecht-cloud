import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { parse } from 'yaml'
import { writeBridgeCredentialHelper } from '#server/utils/agent-bridge'
import { removeFile, sessionCheckoutDir, sessionSandboxName } from '#server/utils/storage'
import { getProject } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { checkoutEnv, LOG_DRIVER, LOG_OPTIONS, PACKAGE_CACHE_MOUNT, unescapeDdevCompose, WEB_MEM_LIMIT, WEB_PIDS_LIMIT, webVolumes } from '#server/daemon/ddev'
import { ENV_KEY_PATTERN } from '#shared/utils/env'
import { DDEV_DEFAULT_NODE, DDEV_DEFAULT_PHP, type ResolvedEnv } from '#shared/utils/env-spec'
import { attachKnecht, ddevWebImage, ensurePackageCache, forgetPreview, KNECHT_CONFIG_FILE, knechtContainer, WEB_PROJECT_DIR } from '#server/daemon/sandbox'
import { prepareMountPoints } from '#server/daemon/sandbox-files'

export const WORKSPACE_LABEL = 'works.knecht.workspace'

// The workspace has no preview: Knecht's own values would point the agent at one.
const PREVIEW_ENV = /^(KNECHT_PREVIEW_URL|KNECHT_INTERNAL_URL|KNECHT_DEV_SERVER_URL|KNECHT_URL_\w+)=/

export function workspaceContainerName(sessionId: number): string {
  return `${sessionSandboxName(sessionId)}-workspace`
}

const starting = new Map<number, Promise<void>>()

export function ensureWorkspaceUp(sessionId: number, log: (text: string) => void = () => {}): Promise<void> {
  let pending = starting.get(sessionId)
  if (!pending) {
    pending = startWorkspace(sessionId, log).finally(() => starting.delete(sessionId))
    starting.set(sessionId, pending)
  }
  return pending
}

export async function workspaceRunning(sessionId: number): Promise<boolean> {
  try {
    const { stdout } = await execa('docker', ['inspect', '-f', '{{.State.Running}}', workspaceContainerName(sessionId)])
    return stdout.trim() === 'true'
  }
  catch {
    return false
  }
}

async function startWorkspace(sessionId: number, log: (text: string) => void): Promise<void> {
  if (await workspaceRunning(sessionId)) return
  const name = workspaceContainerName(sessionId)
  const dir = sessionCheckoutDir(sessionId)
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  const projectKeys = new Set(project?.envVars?.map(e => e.key))
  const { lines, multiline } = splitEnvironment(readWebEnvironment(dir, projectKeys), projectKeys)
  const env = project && checkoutEnv(dir, project)
  const volumes = webVolumes(env ? { projectId: project.id, folders: env.sharedFolders.value } : undefined)
  const image = env ? await stackImage(env, log) : await workspaceImage()
  await execa('docker', ['rm', '-f', name]).catch(() => {})
  await ensurePackageCache()
  await createNetwork(sessionId, name)
  if (env) await prepareMountPoints(dir, env.sharedFolders.value)
  const envDir = await mkdtemp(join(tmpdir(), 'knecht-workspace-'))
  try {
    // A file, not `-e`: the project's env vars hold secrets.
    const envFile = join(envDir, 'env')
    await writeFile(envFile, lines.map(e => `${e}\n`).join(''), { mode: 0o600 })
    await execa('docker', [
      // An init, as in ddev's containers: `sleep` never reaps what a closed terminal or a killed step leaves behind.
      'run', '-d', '--rm', '--init',
      '--name', name,
      '--label', `${WORKSPACE_LABEL}=${sessionId}`,
      '--network', name,
      '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      '--workdir', WEB_PROJECT_DIR,
      '--env-file', envFile,
      ...Object.keys(multiline).flatMap(key => ['--env', key]),
      '--memory', WEB_MEM_LIMIT,
      '--pids-limit', String(WEB_PIDS_LIMIT),
      '--log-driver', LOG_DRIVER,
      ...Object.entries(LOG_OPTIONS).flatMap(([key, value]) => ['--log-opt', `${key}=${value}`]),
      // The image's healthcheck polls supervisord every second, which never runs here.
      '--no-healthcheck',
      '-v', `${dir}:${WEB_PROJECT_DIR}`,
      // Where the ddev shim looks up the project's own web commands.
      '-v', `${join(dir, '.ddev')}:/mnt/ddev_config:ro`,
      '-v', PACKAGE_CACHE_MOUNT,
      ...volumes.flatMap(v => ['-v', v]),
      '--entrypoint', 'sleep',
      image,
      'infinity',
    ], { env: multiline })
  }
  finally {
    await rm(envDir, { recursive: true, force: true })
  }
  // ddev copies its bundled web commands (craft, drush, ...) only into the containers it starts.
  const globalCommands = join(homedir(), '.ddev', 'commands')
  if (existsSync(globalCommands)) await execa('docker', ['cp', globalCommands, `${name}:/usr/local/lib/ddev/global-commands`])
  await attachKnecht(name)
  await writeBridgeCredentialHelper(dir, sessionId).catch(() => {})
}

// A one-off, offline container on the workspace image with only the checkout mounted.
export async function runOnCheckout(sessionId: number, command: string[], input?: string): Promise<string> {
  const [entrypoint, ...args] = command
  const { stdout } = await execa('docker', [
    'run', '--rm', ...(input === undefined ? [] : ['-i']),
    '--network', 'none',
    '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '--workdir', WEB_PROJECT_DIR,
    '-v', `${sessionCheckoutDir(sessionId)}:${WEB_PROJECT_DIR}`,
    '--entrypoint', entrypoint!,
    await workspaceImage(),
    ...args,
  ], { input })
  return stdout
}

// A few MB in git can hold gigabytes of zeros, so what a sandbox committed must not fill the disk of the host.
export const MAX_COMMITTED_FILE_BYTES = 1024 ** 3

// Out of the commit, never through the checkout's files: the sandbox could put a link to a file of the host there.
export async function copyCommittedFile(sessionId: number, path: string, to: string): Promise<void> {
  const copy = execa('docker', [
    'run', '--rm', '--network', 'none',
    '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '--workdir', WEB_PROJECT_DIR,
    '-v', `${sessionCheckoutDir(sessionId)}:${WEB_PROJECT_DIR}:ro`,
    '--entrypoint', 'bash',
    await workspaceImage(),
    // Cut off here too: the sandbox can change the commit after its size was checked.
    '-o', 'pipefail', '-c', 'git cat-file blob "HEAD:$1" | head -c "$2"', 'copy', path, String(MAX_COMMITTED_FILE_BYTES),
  ], { stdout: { file: to } })
  await copy.catch((e: Error) => {
    removeFile(to)
    throw e
  })
}

async function createNetwork(sessionId: number, name: string): Promise<void> {
  const { exitCode, stderr } = await execa('docker', ['network', 'create', '--label', `${WORKSPACE_LABEL}=${sessionId}`, name], { reject: false })
  if (exitCode !== 0 && !stderr.includes('already exists')) throw new Error(`docker network create ${name} failed: ${stderr.trim()}`)
}

const builds = new Map<string, Promise<void>>()

// Only a running build is remembered: a failed one is retried, and a removed image is built again.
function ensureImage(tag: string, dockerfile: string, onBuild = () => {}): Promise<void> {
  let build = builds.get(tag)
  if (!build) {
    build = (async () => {
      if (await execa('docker', ['image', 'inspect', tag]).then(() => true, () => false)) return
      onBuild()
      await execa('docker', ['build', '-t', tag, '-'], { input: dockerfile })
    })().finally(() => builds.delete(tag))
    builds.set(tag, build)
  }
  return build
}

// ddev's per-project build adds the host user; without a passwd entry HOME falls back to /tmp.
async function workspaceImage(): Promise<string> {
  const base = await ddevWebImage()
  const uid = process.getuid?.() ?? 1000
  const gid = process.getgid?.() ?? 1000
  const tag = `knecht-workspace:${base.split(':').at(-1)}-${uid}-${gid}`
  await ensureImage(tag, `FROM ${base}\nRUN (getent group ${gid} || groupadd -g ${gid} knecht) && (getent passwd ${uid} || useradd -m -u ${uid} -g ${gid} -s /bin/bash knecht)\n`)
  return tag
}

const installPhp = (version: string) =>
  `([ -x /usr/bin/php${version} ] || install_php_extensions.sh php${version} "$(dpkg --print-architecture)") && update-alternatives --set php /usr/bin/php${version}`
const installNode = (version: string) => `N_PREFIX=/usr/local/n n install --cleanup ${version}`

// ddev installs the project's versions in its per-project build and start script; a workspace runs neither.
async function stackImage(env: ResolvedEnv, log: (text: string) => void): Promise<string> {
  let image = await workspaceImage()
  for (const { name, version, stock, install } of [
    // Node first: its layer is the big one, and this way projects on different PHP versions share it.
    { name: 'Node', version: env.nodeVersion.value, stock: DDEV_DEFAULT_NODE, install: installNode },
    { name: 'PHP', version: env.phpVersion.value, stock: DDEV_DEFAULT_PHP, install: installPhp },
  ]) {
    if (version === stock) continue
    try {
      // The repo's own ddev config may name anything, and this ends up in a Dockerfile.
      if (!/^v?\d+(\.\d+){0,2}$/.test(version)) throw new Error('not a version number')
      const tag = `${image}-${name.toLowerCase()}${version}`
      await ensureImage(tag, `FROM ${image}\nRUN ${install(version)}\n`, () => log(`\n▶ Installing ${name} ${version} for code sessions (only once)\n`))
      image = tag
    }
    catch (e) {
      console.warn(`[workspace] ${name} ${version}: ${(e as Error).message}`)
      log(`\n${name} ${version} could not be installed: this session runs on ${name} ${stock}\n`)
    }
  }
  return image
}

export async function removeWorkspace(sessionId: number): Promise<void> {
  const name = workspaceContainerName(sessionId)
  // The next workspace may get another IP.
  forgetPreview(sessionId)
  const self = await knechtContainer()
  if (self) await execa('docker', ['network', 'disconnect', name, self]).catch(() => {})
  await execa('docker', ['rm', '-f', name]).catch(() => {})
  await execa('docker', ['network', 'rm', name]).catch(() => {})
}

interface DdevProjectConfig {
  name?: string
  type?: string
  docroot?: string
  composer_root?: string
  php_version?: string | number
  nodejs_version?: string | number
  webserver_type?: string
  web_environment?: string[]
}

// The web service's env as Knecht last wrote it for this checkout.
// `projectKeys` are the project's own env vars, which win over Knecht's preview values.
export function readWebEnvironment(checkoutDir: string, projectKeys: Set<string> = new Set()): string[] {
  const repo = readCheckoutYaml(checkoutDir, 'config.yaml') as DdevProjectConfig | null
  const knecht = readCheckoutYaml(checkoutDir, KNECHT_CONFIG_FILE) as DdevProjectConfig | null
  if (!knecht) throw new Error(`The checkout has no Knecht environment config in ${join(checkoutDir, '.ddev')}`)
  const environment = [...repo?.web_environment ?? [], ...knecht.web_environment ?? []]
    .filter(e => !PREVIEW_ENV.test(e) || projectKeys.has(e.slice(0, e.indexOf('='))))
  // An env file takes values literally, without compose's `$$` or ddev's YAML escapes.
  return [...ddevProjectEnv({ ...repo, ...knecht }), ...environment].map(e => unescapeDdevCompose(e).replaceAll('$$', '$'))
}

// These steer the docker command itself, which runs outside the sandbox.
const HOST_ENV = /^(?:PATH|HOME|TMPDIR|(?:DOCKER|BUILDX|BUILDKIT|LD_|DYLD_|SSL_CERT|OTEL|XDG)\w*|GO(?:DEBUG|GC|MAXPROCS|MEMLIMIT|TRACEBACK|COVERDIR|RACE)|\w+_PROXY)$/i

// An env file has one variable per line, so a longer value goes through docker's own environment. Code in the
// checkout can change that value, so only a variable of the project goes there, and none that docker itself reads.
function splitEnvironment(environment: string[], projectKeys: Set<string>): { lines: string[], multiline: Record<string, string> } {
  const lines: string[] = []
  const multiline = new Map<string, string>()
  for (const entry of environment) {
    const key = entry.slice(0, Math.max(0, entry.indexOf('=')))
    // Docker fills a name without a value from its own environment, which holds Knecht's secrets.
    if (!key) continue
    if (entry.includes('\n') && ENV_KEY_PATTERN.test(key) && projectKeys.has(key) && !HOST_ENV.test(key)) {
      multiline.set(key, entry.slice(key.length + 1))
      continue
    }
    // `--env` beats the env file, but the last entry has to win.
    multiline.delete(key)
    lines.push(entry.replaceAll('\n', '\\n'))
  }
  return { lines, multiline: Object.fromEntries(multiline) }
}

// What ddev sets in every web container; the shim and CMS settings files read it.
function ddevProjectEnv(cfg: DdevProjectConfig): string[] {
  const entries: Record<string, string | number | undefined> = {
    IS_DDEV_PROJECT: 'true',
    DDEV_PROJECT: cfg.name,
    DDEV_SITENAME: cfg.name,
    DDEV_PROJECT_TYPE: cfg.type,
    DDEV_DOCROOT: cfg.docroot,
    DDEV_COMPOSER_ROOT: cfg.composer_root ? join(WEB_PROJECT_DIR, cfg.composer_root) : WEB_PROJECT_DIR,
    DDEV_PHP_VERSION: cfg.php_version,
    DDEV_WEBSERVER_TYPE: cfg.webserver_type,
  }
  return Object.entries(entries).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`)
}

// No session code runs while its workspace starts, so lstat cannot be raced here. A link
// could point at another session's Knecht config and hand this sandbox that project's secrets.
function readCheckoutYaml(checkoutDir: string, name: string): unknown {
  const ddevDir = join(checkoutDir, '.ddev')
  const path = join(ddevDir, name)
  const dirStat = lstatSync(ddevDir, { throwIfNoEntry: false })
  if (!dirStat) return null
  if (!dirStat.isDirectory()) throw new Error(`${ddevDir} is not a directory`)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile()) throw new Error(`${path} is not a regular file`)
  return parse(readFileSync(path, 'utf8'))
}
