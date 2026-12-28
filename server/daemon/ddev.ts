import { parse, stringify } from 'yaml'
import type { Session } from '#server/db/schema'
import { ENV_VARS_UNREADABLE, type EnvVar } from '#shared/utils/env'
import { resolveEnv, type DdevDatabase, type DetectedEnv, type EnvOverrides, type PackageManager, type ResolvedEnv, type UrlMode } from '#shared/utils/env-spec'
import type { ProjectSetupState } from '#shared/utils/setup'
import { PREVIEW_FORWARD_PORT, previewHostname, previewLabel } from '#shared/utils/preview-host'
import { listConfined, mkdirConfined, readConfined, removeConfined, writeConfined } from '#server/utils/confined-fs'
import { checkoutReader, detectEnv, GENERATED_MARKER, parseDdevConfig, repoShipsDdevConfig, type DdevConfigFile } from '#server/utils/env-detect'
import { sessionEnv } from '#server/utils/knecht-env'
import { dashboardOrigin } from '#server/utils/origin'
import { sandboxToolMounts } from '#server/utils/sandbox-tools'
import { normalizeSharedFolder, packageCacheVolume, projectSharedDir, sessionSandboxName } from '#server/utils/storage'
import { KNECHT_CONFIG_FILE, sharedWebImage, WEB_PROJECT_DIR } from '#server/daemon/sandbox'
import { AGENT_BROWSER_DOCKERFILE, AGENT_BROWSER_IMAGE_FILE } from '#server/utils/agent-browser'

export type { UrlMode }

export const WEB_MEM_LIMIT = '4g'
const DB_MEM_LIMIT = '1g'
export const WEB_PIDS_LIMIT = 2048
// The daemon's default json-file log never rotates. Named explicitly, since these options fail under another driver.
export const LOG_DRIVER = 'json-file'
export const LOG_OPTIONS = { 'max-size': '10m', 'max-file': '3' }

export const DEV_DAEMON_GROUP = 'webextradaemons'
export const DEV_DAEMON_NAME = 'knecht-dev'
export const DEV_DAEMON = `${DEV_DAEMON_GROUP}:${DEV_DAEMON_NAME}`

export interface PreviewSession {
  previewHosts: string[]
  previewPort: number | null
}

// A repo's own ddev config always carries a hostname, so an empty host list means a generated environment.
export function devServerIsPreview(session: PreviewSession): boolean {
  return session.previewHosts.length === 0 && session.previewPort != null
}

export function previewTargetPort(session: PreviewSession, devLabel = false): number {
  return devLabel || devServerIsPreview(session) ? PREVIEW_FORWARD_PORT : 80
}

// ddev keeps web's caches in a per-project volume, which a session's `ddev delete`
// removes, so the sessions of a project share a volume of Knecht's own instead.
// pnpm 9 and 10 only read the npm-style cache name, and that name makes npm
// warn on every call, so it is only set for pnpm repos.
const PACKAGE_CACHE = '/mnt/knecht-package-cache'
const PACKAGE_CACHE_ENV = [
  `COMPOSER_CACHE_DIR=${PACKAGE_CACHE}/composer`,
  `npm_config_cache=${PACKAGE_CACHE}/npm`,
  `COREPACK_HOME=${PACKAGE_CACHE}/corepack`,
  `pnpm_config_store_dir=${PACKAGE_CACHE}/pnpm-store`,
  `YARN_CACHE_FOLDER=${PACKAGE_CACHE}/yarn`,
  `YARN_GLOBAL_FOLDER=${PACKAGE_CACHE}/yarn-berry`,
  `BUN_INSTALL_CACHE_DIR=${PACKAGE_CACHE}/bun`,
]
const PNPM_LEGACY_STORE_ENV = `npm_config_store_dir=${PACKAGE_CACHE}/pnpm-store`

export interface SessionEnvProject extends EnvOverrides {
  id: number
  name: string
  envVars: EnvVar[] | null
  setup?: ProjectSetupState | null
}

export interface SessionEnvResult {
  env: ResolvedEnv
  urlMode: UrlMode
  warnings: string[]
  configError?: string
  injected: number
  devServerPort: number | null
  changed: boolean
}

// The caller must pin urlMode and devServerPort on the session right away: the preview proxy reads both live.
export async function configureSessionEnv(checkoutDir: string, project: SessionEnvProject, session: Pick<Session, 'id' | 'tier' | 'urlMode'>): Promise<SessionEnvResult> {
  if (!project.envVars) throw new Error(ENV_VARS_UNREADABLE)
  const detected = detectEnv(checkoutReader(checkoutDir), project.name)
  const env = resolveCheckout(detected, project, session.id)
  // Baked into the environment on the first boot. A preview without one is from before the setting existed.
  const urlMode = session.tier === 'preview' ? session.urlMode ?? 'rewrite' : env.urlMode.value
  const written = await writeDdevConfig(checkoutDir, {
    sessionId: session.id,
    env,
    envVars: project.envVars,
    urlMode,
    shared: { projectId: project.id, folders: env.sharedFolders.value },
  })
  shieldGeneratedFiles(checkoutDir, env.sharedFolders.value)
  return { env, urlMode, warnings: detected.warnings, configError: detected.configError, ...written }
}

const GIT_EXCLUDE = '.git/info/exclude'

// The generated ddev config carries secrets and the git actions run `git add -A`,
// so these go into info/exclude. ddev drops more files into a generated .ddev/ on start.
function shieldGeneratedFiles(dir: string, sharedFolders: string[]): void {
  const patterns = [
    ...(repoShipsDdevConfig(checkoutReader(dir)('.ddev/config.yaml'))
      ? ['/.ddev/.env.web', `/.ddev/${KNECHT_CONFIG_FILE}`, `/.ddev/${KNECHT_COMPOSE_FILE}`, `/.ddev/${KNECHT_ENV_FILE}`, '/.ddev/mysql/00-knecht-lowmem.cnf', `/.ddev/web-build/${AGENT_BROWSER_IMAGE_FILE}`, `/.ddev/web-build/${BUN_IMAGE_FILE}`]
      : ['/.ddev/']),
    '/.knecht/',
    ...sharedFolders.map(normalizeSharedFolder).filter(p => p !== null).map(p => `/${p}/`),
  ]
  try {
    const current = checkoutReader(dir)(GIT_EXCLUDE) ?? ''
    const lines = current.split('\n')
    const missing = patterns.filter(p => !lines.includes(p))
    if (!missing.length) return
    writeConfined(dir, GIT_EXCLUDE, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`)
  }
  catch {
    // Best-effort.
  }
}

export function checkoutEnv(checkoutDir: string, project: SessionEnvProject, sessionId: number): ResolvedEnv {
  return resolveCheckout(detectEnv(checkoutReader(checkoutDir), project.name), project, sessionId)
}

// In the session of the setup knecht.yaml counts alone, so what the agent leaves out is off, and not as the user had it.
function resolveCheckout(detected: DetectedEnv, project: SessionEnvProject, sessionId: number): ResolvedEnv {
  return resolveEnv(detected, project.setup?.sessionId === sessionId && detected.repoConfig ? {} : project)
}

export interface SharedFolderConfig {
  projectId: number
  folders: string[]
}

export interface DdevConfigInput {
  sessionId: number
  env: ResolvedEnv
  envVars: EnvVar[]
  urlMode: UrlMode
  shared: SharedFolderConfig
}

const BUN_IMAGE_FILE = 'Dockerfile.knecht'
export const KNECHT_COMPOSE_FILE = 'docker-compose.zzz-knecht.yaml'
// ddev applies its env files by name and on top of web_environment, so this one has the last word.
const KNECHT_ENV_FILE = '.env.web.zzz-knecht'
// ddev would merge leftover old override files in (list fields get appended), so every write removes them.
const LEGACY_OVERRIDE_FILES = ['config.knecht.yaml', 'docker-compose.knecht.yaml']

// XDEBUG_MODE=off: ddev's merge ignores `xdebug_enabled: false`.
export async function writeDdevConfig(checkoutDir: string, { sessionId, env, envVars, urlMode, shared }: DdevConfigInput): Promise<Pick<SessionEnvResult, 'injected' | 'devServerPort' | 'changed'>> {
  const name = sessionSandboxName(sessionId)
  const devServer = devServerFor(env)
  let changed = false
  if (env.source === 'generated') {
    changed = syncFile(checkoutDir, '.ddev/config.yaml', `${GENERATED_MARKER}\n` + stringify({
      name,
      type: 'php',
      docroot: '',
      webserver_type: 'generic',
      php_version: env.phpVersion.value,
      nodejs_version: env.nodeVersion.value,
      ...(env.database.value ? { database: ddevDatabaseConfig(env.database.value) } : { omit_containers: ['db'] }),
      corepack_enable: true,
      disable_settings_management: true,
    })) || changed
  }
  changed = writeBunImageFile(checkoutDir, env) || changed
  const doc: {
    name: string
    corepack_enable?: true
    webimage?: string
    web_environment?: string[]
    web_extra_daemons?: { name: string, command: string, directory: string }[]
  } = { name }
  if (env.source === 'ddev' && needsCorepack(env.packageManager.value)) doc.corepack_enable = true
  const translate = urlMode === 'env'
    ? envUrlTranslator(env.hosts.value, sessionId)
    : (v: string) => v
  const hasPreview = env.source === 'ddev' || devServer !== null
  for (const legacy of LEGACY_OVERRIDE_FILES) changed = removeFile(checkoutDir, `.ddev/${legacy}`) || changed
  const ownWebImage = setsWebImage(checkoutDir)
  if (hasPreview && !ownWebImage) doc.webimage = await sharedWebImage()
  const session = hasPreview ? sessionEnv(sessionId, env.hosts.value, devServer?.port ?? null) : {}
  Object.assign(session, ddevUrlEnv(env.hosts.value, session.KNECHT_PREVIEW_URL, translate), { XDEBUG_MODE: 'off' })
  const known = new Map(Object.entries(session))
  const environment: string[] = []
  for (const e of envVars) {
    const value = translate(expandEnvRefs(e.value, known))
    known.set(e.key, value)
    environment.push(`${e.key}=${escapeForCompose(value)}`)
  }
  // A project's own line for a session variable wins on purpose.
  environment.push(...Object.entries(session)
    .filter(([key]) => !envVars.some(e => e.key === key))
    .map(([key, value]) => `${key}=${value}`))
  environment.push(...PACKAGE_CACHE_ENV)
  if (env.packageManager.value.name === 'pnpm') environment.push(PNPM_LEGACY_STORE_ENV)
  // Vite 5.4.12/6.0.9 and up read one extra allowed host from this variable. A repo
  // that runs Vite itself behind its nginx sees the preview host, so it needs it too.
  const viteUrl = session.KNECHT_DEV_SERVER_URL ?? session.KNECHT_PREVIEW_URL
  if (viteUrl) environment.push(`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${new URL(viteUrl).hostname}`)
  const daemons: { name: string, command: string, directory: string }[] = []
  if (devServer !== null) {
    environment.push(`KNECHT_DEV_COMMAND=${escapeForCompose(devServer.command)}`)
    daemons.push(
      { name: DEV_DAEMON_NAME, command: DEV_DAEMON_COMMAND, directory: WEB_PROJECT_DIR },
      { name: 'knecht-forward', command: `exec knecht-forward ${PREVIEW_FORWARD_PORT} ${devServer.port}`, directory: WEB_PROJECT_DIR },
    )
  }
  const loopback = urlMode === 'env' ? previewLoopback(session, env.source === 'ddev' ? 80 : devServer?.port ?? null) : null
  if (loopback) {
    environment.push(`VIRTUAL_HOST=${[`${name}.ddev.site`, ...loopback.hosts].join(',')}`)
    if (loopback.forward) daemons.push({ name: 'knecht-loopback', command: `exec knecht-forward ${loopback.forward.from} ${loopback.forward.to}`, directory: WEB_PROJECT_DIR })
  }
  if (daemons.length) doc.web_extra_daemons = daemons
  if (environment.length) doc.web_environment = environment.map(escapeForDdevCompose)
  const marker = '#ddev-silent-no-warn\n'
  changed = syncFile(checkoutDir, `.ddev/${KNECHT_CONFIG_FILE}`, marker + stringify(doc)) || changed
  changed = syncFile(checkoutDir, `.ddev/${KNECHT_COMPOSE_FILE}`, marker + stringify(composeOverride({
    hasDb: env.hasDb.value,
    cache: packageCacheVolume(shared.projectId),
    volumes: webVolumes(shared),
    extraHosts: loopback?.hosts.map(host => `${host}:127.0.0.1`) ?? [],
  }))) || changed
  const siteUrls = siteUrlEnv(readDdevConfig(checkoutDir), known, translate)
  const envFile = `.ddev/${KNECHT_ENV_FILE}`
  changed = (siteUrls.length ? syncFile(checkoutDir, envFile, marker + siteUrls.map(([key, url]) => `${key}='${url}'\n`).join('')) : removeFile(checkoutDir, envFile)) || changed
  if (env.hasDb.value && !env.database.value?.startsWith('postgres:')) changed = writeLowmemDbConfig(checkoutDir, marker) || changed
  changed = writeBrowserImageFile(checkoutDir, hasPreview && ownWebImage) || changed
  return { injected: envVars.length, devServerPort: devServer?.port ?? null, changed }
}

// Compose interpolates an unescaped `$` against the HOST environment.
const escapeForCompose = (value: string) => value.replace(/\$/g, () => '$$')

// ddev pastes each entry between double quotes into its compose YAML without escaping it.
function escapeForDdevCompose(entry: string): string {
  return entry.replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n')
}

export function unescapeDdevCompose(entry: string): string {
  return entry.replace(/\\(["\\n])/g, (_, c: string) => c === 'n' ? '\n' : c)
}

interface PreviewLoopback {
  hosts: string[]
  forward: { from: number, to: number } | null
}

// A site that calls its own public URL from inside the container (SSR data fetches,
// sitemap builders) must land on its own web server, as the ddev.site hostname does
// locally. The preview hostnames resolve to the container itself (compose extra_hosts),
// go into ddev's in-container certificate (VIRTUAL_HOST, read by its start script), and a
// dashboard port other than the web server's is forwarded. The dev origin shares the
// forward: a TCP forwarder cannot tell hosts apart, and nothing fetches its own dev server.
function previewLoopback(session: Record<string, string>, webPort: number | null): PreviewLoopback | null {
  if (!session.KNECHT_PREVIEW_URL || webPort === null) return null
  const hosts = [...new Set(Object.entries(session)
    .filter(([key]) => key === 'KNECHT_PREVIEW_URL' || key === 'KNECHT_DEV_SERVER_URL' || key.startsWith('KNECHT_URL_'))
    .map(([, value]) => new URL(value).hostname))]
  const url = new URL(session.KNECHT_PREVIEW_URL)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  const served = webPort === 80 ? [80, 443] : [webPort]
  const forward = url.protocol === 'http:' && !served.includes(port) ? { from: port, to: webPort } : null
  return { hosts, forward }
}

// ddev leaves DDEV_PRIMARY_URL, DDEV_HOSTNAME and DDEV_SCHEME empty without the
// router, and its Drupal/TYPO3/WordPress settings files build URLs from them.
function ddevUrlEnv(hosts: string[], preview: string | undefined, translate: (value: string) => string): Record<string, string> {
  const primary = hosts.length ? translate(`https://${hosts[0]}`) : preview
  if (!primary) return {}
  const url = new URL(primary)
  return {
    DDEV_PRIMARY_URL: primary,
    DDEV_PRIMARY_URL_WITHOUT_PORT: `${url.protocol}//${url.hostname}`,
    DDEV_PRIMARY_URL_PORT: url.port || (url.protocol === 'https:' ? '443' : '80'),
    DDEV_SCHEME: url.protocol.slice(0, -1),
    DDEV_HOSTNAME: hosts.length ? hosts.map(translate).join(',') : url.hostname,
  }
}

// Without its router, ddev takes the port of the web container for the address of the site, and tells the app under these names.
const DDEV_SITE_URLS: Record<string, Record<string, string>> = {
  'asterios': { APP_URL: '' },
  'cakephp': { APP_FULL_BASE_URL: '' },
  'craftcms': { PRIMARY_SITE_URL: '' },
  'laravel': { APP_URL: '' },
  'shopware6': { APP_URL: '' },
  'wp-bedrock': { WP_HOME: '', WP_SITEURL: '/wp' },
}

// What the project sets wins, then what the repository sets.
function siteUrlEnv(config: DdevConfigFile | null, known: Map<string, string>, translate: (value: string) => string): [string, string][] {
  const primary = known.get('DDEV_PRIMARY_URL')
  if (!config || !primary) return []
  const repo = new Map(config.webEnvironment.map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]))
  const paths = { DRUSH_OPTIONS_URI: '', ...(config.managesSettings && DDEV_SITE_URLS[config.type ?? '']) }
  return Object.entries(paths).map(([key, path]) => {
    const own = repo.get(key)
    return [key, known.get(key) ?? (own ? translate(expandEnvRefs(own, known)) : `${primary}${path}`)]
  })
}

function syncFile(checkoutDir: string, path: string, text: string): boolean {
  if (checkoutReader(checkoutDir)(path) === text) return false
  writeConfined(checkoutDir, path, text)
  return true
}

function removeFile(checkoutDir: string, path: string): boolean {
  if (readConfined(checkoutDir, path) === null) return false
  removeConfined(checkoutDir, path)
  return true
}

function devServerFor(env: ResolvedEnv): { command: string, port: number } | null {
  if (!env.devServer.value || env.previewPort.value === null) return null
  return { command: env.devServer.value, port: env.previewPort.value }
}

// The command travels as a variable, because ddev, supervisord and bash each unquote a daemon's line differently.
// `exec knecht-run` replaces ddev's outer bash so supervisord waits for the whole process tree to exit.
const DEV_DAEMON_COMMAND = String.raw`exec knecht-run bash -lc \"$KNECHT_DEV_COMMAND\"`

// ddev's image has npm and yarn 1. Developers often run the others on their own machine, so a repo's config may not mention them.
function needsCorepack({ name, version }: PackageManager): boolean {
  return name === 'pnpm' || (name === 'yarn' && version !== null && !version.startsWith('1.'))
}

function writeBunImageFile(checkoutDir: string, env: ResolvedEnv): boolean {
  const dockerfile = `.ddev/web-build/${BUN_IMAGE_FILE}`
  const { name, version } = env.packageManager.value
  if (name !== 'bun') return removeFile(checkoutDir, dockerfile)
  return syncFile(checkoutDir, dockerfile, `RUN npm install -g bun@${version ?? 'latest'}\n`)
}

function setsWebImage(checkoutDir: string): boolean {
  return listConfined(checkoutDir, '.ddev')
    .filter(({ name }) => /^config\.(.+\.)?ya?ml$/.test(name) && name !== KNECHT_CONFIG_FILE)
    .some(({ name }) => {
      try {
        return !!(parse(checkoutReader(checkoutDir)(`.ddev/${name}`) ?? '') as { webimage?: string } | null)?.webimage
      }
      catch {
        return false
      }
    })
}

// A repo with its own web image cannot build on the shared one, so it gets the browser as a layer of its own.
function writeBrowserImageFile(checkoutDir: string, needed: boolean): boolean {
  const dockerfile = `.ddev/web-build/${AGENT_BROWSER_IMAGE_FILE}`
  if (!needed) return removeFile(checkoutDir, dockerfile)
  return syncFile(checkoutDir, dockerfile, AGENT_BROWSER_DOCKERFILE)
}

function ddevDatabaseConfig(database: DdevDatabase): { type: string, version: string } {
  const [type, version] = database.split(':') as [string, string]
  return { type, version }
}

function writeLowmemDbConfig(checkoutDir: string, marker: string): boolean {
  return syncFile(checkoutDir, '.ddev/mysql/00-knecht-lowmem.cnf', `${marker}[mysqld]
innodb-buffer-pool-size = 256M
performance_schema = OFF
max-connections = 30
tmp-table-size = 16M
max-heap-table-size = 16M
key-buffer-size = 8M
`)
}

// A missing bind source makes docker create it root-owned.
function sharedFolderMounts({ projectId, folders }: SharedFolderConfig): string[] {
  const root = projectSharedDir(projectId)
  return folders.map(normalizeSharedFolder).filter(path => path !== null).map((path) => {
    mkdirConfined(root, path)
    return `${root}/${path}:${WEB_PROJECT_DIR}/${path}`
  })
}

// Built from Knecht's own inputs only: the compose file that carries them sits in the
// sandbox-writable checkout, so nothing may read them back from there.
export function webVolumes(shared: SharedFolderConfig): string[] {
  return [`${packageCacheVolume(shared.projectId)}:${PACKAGE_CACHE}`, ...sandboxToolMounts(), ...sharedFolderMounts(shared)]
}

// A db entry without an image is a compose error when ddev omits the db.
function composeOverride({ hasDb, cache, volumes, extraHosts }: { hasDb: boolean, cache: string, volumes: string[], extraHosts: string[] }): Record<string, unknown> {
  // Two copies: one shared object would be written as a YAML alias.
  const logging = () => ({ driver: LOG_DRIVER, options: { ...LOG_OPTIONS } })
  return {
    services: {
      web: {
        mem_limit: WEB_MEM_LIMIT,
        pids_limit: WEB_PIDS_LIMIT,
        logging: logging(),
        volumes,
        ...(extraHosts.length ? { extra_hosts: extraHosts } : {}),
      },
      ...(hasDb ? { db: { mem_limit: DB_MEM_LIMIT, logging: logging() } } : {}),
    },
    volumes: { [cache]: { name: cache, external: true } },
  }
}

// Longest host first, or a host that is a suffix of another is half-translated.
function envUrlTranslator(hosts: string[], sessionId: number): (value: string) => string {
  const base = dashboardOrigin()
  if (!base || !hosts.length) return v => v
  const origin = new URL(base)
  const primary = hosts[0]
  const mappings = [...hosts]
    .sort((a, b) => b.length - a.length)
    .map((host) => {
      const label = host === primary ? undefined : previewLabel(host)
      return {
        url: new RegExp(`https?://${RegExp.escape(host)}`, 'gi'),
        bare: new RegExp(RegExp.escape(host), 'gi'),
        previewOrigin: `${origin.protocol}//${previewHostname(sessionId, origin.host, label)}`,
        previewBare: previewHostname(sessionId, origin.hostname, label),
      }
    })
  return (value: string) => {
    for (const m of mappings) {
      value = value
        .replace(m.url, () => m.previewOrigin)
        .replace(m.bare, () => m.previewBare)
    }
    return value
  }
}

// Unknown names stay as written: a literal `$` in a password must survive.
function expandEnvRefs(value: string, known: Map<string, string>): string {
  return value.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (match, braced: string | undefined, bare: string | undefined) =>
    known.get(braced ?? bare!) ?? match)
}

// Every session has its own addresses, so a value that is saved for all of them refers to them by name.
export function referToSessionUrls(value: string, sessionId: number, env: ResolvedEnv): string {
  const { KNECHT_INTERNAL_URL: _, ...urls } = sessionEnv(sessionId, env.hosts.value, devServerFor(env)?.port ?? null)
  return Object.entries(urls).reduce((text, [key, url]) => text.replaceAll(url, () => `\${${key}}`), value)
}

export function readDdevConfig(checkoutDir: string): DdevConfigFile | null {
  const text = checkoutReader(checkoutDir)('.ddev/config.yaml')
  return text === null ? null : parseDdevConfig(text)
}
