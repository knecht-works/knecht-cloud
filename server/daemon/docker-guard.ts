import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttp2Server } from 'node:http2'
import { createServer as createSocketServer, type Socket } from 'node:net'
import { dirname, posix } from 'node:path'
import { mkdirConfined } from '#server/utils/confined-fs'

// Everything that starts a session's containers talks to the Docker daemon through this proxy.
// What a container may get from the host is decided here, on the request that creates it: any
// check of the files it was made from could be outrun by the session, which can rewrite them.

export interface GuardScope {
  /** The session's ddev project name. Its containers, networks and volumes start with it. */
  name: string
  checkout: string
  /** Host directories a sandbox writes: a mount from inside one must not follow a link out of it. */
  writable: { dir: string, volume: string }[]
  readable: string[]
  volumes: string[]
}

interface CreateBody {
  Labels?: Record<string, string> | null
  HostConfig?: Record<string, unknown> | null
  NetworkingConfig?: { EndpointsConfig?: Record<string, unknown> | null } | null
}

interface Mount {
  Type?: string
  Source?: string
  Target?: string
  ReadOnly?: boolean
  VolumeOptions?: { Subpath?: string, NoCopy?: boolean, Labels?: Record<string, string>, DriverConfig?: { Name?: string, Options?: Record<string, string> } | null } | null
}

export class Refused extends Error {
  constructor(what: string) {
    super(`Knecht does not allow this environment ${what}`)
  }
}

const SESSION_LABEL = 'works.knecht.session'
const COMPOSE_LABEL = 'com.docker.compose.project'
const DDEV_LABEL = 'com.ddev.site-name'
const DDEV_NETWORK = 'ddev_default'

// Limits and settings of the container itself. An option that is neither here nor checked below is refused.
const HARMLESS_OPTIONS = new Set([
  'Memory', 'MemorySwap', 'MemoryReservation', 'MemorySwappiness', 'KernelMemory', 'NanoCpus', 'CpuShares', 'CpuPeriod', 'CpuQuota', 'CpuCount', 'CpuPercent',
  'CpusetCpus', 'CpusetMems', 'PidsLimit', 'Ulimits', 'ShmSize', 'BlkioWeight', 'PortBindings', 'PublishAllPorts', 'RestartPolicy', 'AutoRemove', 'Dns', 'DnsOptions',
  'DnsSearch', 'ExtraHosts', 'GroupAdd', 'Init', 'ReadonlyRootfs', 'Tmpfs', 'Sysctls', 'CapDrop', 'ConsoleSize', 'Annotations', 'Links',
])
const CAPABILITIES = new Set([
  'AUDIT_WRITE', 'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'MKNOD', 'NET_BIND_SERVICE', 'NET_RAW', 'SETFCAP', 'SETGID', 'SETPCAP', 'SETUID', 'SYS_CHROOT',
  // ddev's own web and db containers ask for these two, Elasticsearch and friends for the last.
  'SYS_PTRACE', 'SYS_NICE', 'IPC_LOCK',
])
const LOG_DRIVERS = new Set(['', 'json-file', 'local', 'none'])

function isEmpty(value: unknown): boolean {
  return !value || (typeof value === 'object' && !Object.keys(value).length)
}

// Docker matches field names whatever their case, so another spelling of a checked one would slip past.
function exactly(value: object | null | undefined, ...fields: string[]): void {
  const fold = (name: string) => name.toUpperCase().toLowerCase()
  const known = new Map(fields.map(field => [fold(field), field]))
  const odd = Object.keys(value ?? {}).find(key => (known.get(fold(key)) ?? key) !== key)
  if (odd) throw new Refused(`the field ${odd}`)
}

export function owns(scope: GuardScope, name: string): boolean {
  const own = name.replace(/^ddev-/, '')
  return own === scope.name || own.startsWith(`${scope.name}-`) || own.startsWith(`${scope.name}_`)
}

const checks: Record<string, (value: unknown, scope: GuardScope) => string | false> = {
  Privileged: value => !!value && 'a privileged container',
  CapAdd: (value) => {
    const extra = ((value ?? []) as string[]).find(cap => !CAPABILITIES.has(cap.toUpperCase().replace(/^CAP_/, '')))
    return !!extra && `the capability ${extra}`
  },
  SecurityOpt: (value) => {
    const extra = ((value ?? []) as string[]).find(opt => !opt.startsWith('no-new-privileges'))
    return !!extra && `the security option ${extra}`
  },
  NetworkMode: (value, scope) => {
    const mode = String(value ?? '')
    return !['', 'default', 'bridge', 'none', DDEV_NETWORK].includes(mode) && !owns(scope, mode) && `the network mode ${mode}`
  },
  // An empty list takes Docker's protection off these paths, null leaves it on.
  MaskedPaths: value => !!value && 'unmasked system paths',
  ReadonlyPaths: value => !!value && 'writable system paths',
  LogConfig: (value) => {
    exactly(value as object | null, 'Type')
    const driver = (value as { Type?: string } | null)?.Type ?? ''
    return !LOG_DRIVERS.has(driver) && `the log driver ${driver}`
  },
  ...Object.fromEntries(['IpcMode', 'CgroupnsMode'].map(key => [key, (value: unknown) =>
    !['', 'none', 'private', 'shareable'].includes(String(value ?? '')) && `${key} ${String(value)}`])),
}

function parseBind(bind: string): Mount {
  const [source = '', target = '', options = ''] = bind.split(':')
  return { Type: source.startsWith('/') ? 'bind' : 'volume', Source: source, Target: target, ReadOnly: options.split(',').includes('ro') }
}

function confineMount(mount: Mount, scope: GuardScope): Mount {
  exactly(mount, 'Type', 'Source', 'Target', 'ReadOnly', 'VolumeOptions')
  exactly(mount.VolumeOptions, 'DriverConfig')
  if (mount.Type === 'tmpfs' || mount.Type === 'image') return mount
  const source = mount.Source ?? ''
  if (mount.Type === 'volume') {
    if (source && !owns(scope, source) && !scope.volumes.includes(source)) throw new Refused(`the volume ${source}: volumes must belong to it`)
    if (!isEmpty(mount.VolumeOptions?.DriverConfig)) throw new Refused(`driver options on the volume ${source}`)
    return mount
  }
  if (mount.Type !== 'bind') throw new Refused(`a mount of type ${mount.Type}`)
  const path = posix.normalize(source).replace(/(.)\/$/, '$1')
  const within = (dir: string) => path === dir || path.startsWith(`${dir}/`)
  const plain = { Type: 'bind', Source: path, Target: mount.Target }
  if (path === scope.checkout) return { ...plain, ReadOnly: mount.ReadOnly }
  const writable = scope.writable.find(w => path !== w.dir && within(w.dir))
  if (writable) {
    const subpath = path.slice(writable.dir.length + 1)
    if (!existsSync(path)) mkdirConfined(writable.dir, subpath)
    // Docker itself resolves a volume's subpath without ever leaving the volume.
    return {
      Type: 'volume',
      Source: writable.volume,
      Target: mount.Target,
      ReadOnly: mount.ReadOnly,
      VolumeOptions: {
        Subpath: subpath,
        NoCopy: true,
        Labels: { [COMPOSE_LABEL]: `ddev-${scope.name}` },
        DriverConfig: { Name: 'local', Options: { type: 'none', o: 'bind', device: writable.dir } },
      },
    }
  }
  if (scope.readable.some(within)) return { ...plain, ReadOnly: true }
  throw new Refused(`the host path ${path}: only paths of the repository can be mounted`)
}

export function confineContainer(body: CreateBody, scope: GuardScope): CreateBody {
  exactly(body, 'Labels', 'HostConfig', 'NetworkingConfig')
  exactly(body.NetworkingConfig, 'EndpointsConfig')
  exactly(body.HostConfig, 'Binds', 'Mounts', ...HARMLESS_OPTIONS, ...Object.keys(checks))
  const { Binds, Mounts, ...host } = (body.HostConfig ?? {}) as Record<string, unknown> & { Binds?: string[] | null, Mounts?: Mount[] | null }
  for (const [key, value] of Object.entries(host)) {
    const check = checks[key]
    const refused = check ? check(value, scope) : !HARMLESS_OPTIONS.has(key) && !isEmpty(value) && `the option ${key}`
    if (refused) throw new Refused(refused)
  }
  for (const network of Object.keys(body.NetworkingConfig?.EndpointsConfig ?? {})) {
    if (!['default', 'bridge', 'none', DDEV_NETWORK].includes(network) && !owns(scope, network)) throw new Refused(`the network ${network}`)
  }
  const labels = body.Labels ?? {}
  for (const label of [COMPOSE_LABEL, DDEV_LABEL]) {
    if (labels[label] && !owns(scope, labels[label])) throw new Refused(`the label ${label}=${labels[label]}`)
  }
  const mounts = [...(Binds ?? []).map(parseBind), ...(Mounts ?? [])].map(mount => confineMount(mount, scope))
  return { ...body, Labels: { ...labels, [SESSION_LABEL]: scope.name }, HostConfig: { ...host, Binds: null, Mounts: mounts } }
}

function confineVolume(body: { Name?: string, Driver?: string, DriverOpts?: unknown }, scope: GuardScope) {
  exactly(body, 'Name', 'Driver', 'DriverOpts', 'Options')
  const name = body.Name ?? ''
  if (name && !owns(scope, name) && !scope.volumes.includes(name)) throw new Refused(`the volume ${name}: volumes must belong to it`)
  if (!['', 'local'].includes(body.Driver ?? '') || !isEmpty(body.DriverOpts)) throw new Refused(`driver options on the volume ${name}`)
  return body
}

function confineNetwork(body: { Name?: string, Driver?: string, Options?: unknown }, scope: GuardScope) {
  exactly(body, 'Name', 'Driver', 'DriverOpts', 'Options')
  const name = body.Name ?? ''
  if (name !== DDEV_NETWORK && !owns(scope, name)) throw new Refused(`the network ${name}`)
  if (!['', 'bridge'].includes(body.Driver ?? '') || !isEmpty(body.Options)) throw new Refused(`driver options on the network ${name}`)
  return body
}

function confineExec(body: { Privileged?: boolean }) {
  exactly(body, 'Privileged')
  if (body.Privileged) throw new Refused('a privileged command')
  return body
}

type Inspect = (path: string) => Promise<unknown>
type Rewrite = (body: never, scope: GuardScope, inspect: Inspect) => unknown

async function mayTouch(id: string, scope: GuardScope, inspect: Inspect): Promise<boolean> {
  const found = await inspect(`/containers/${encodeURIComponent(id)}/json`) as { Config?: { Labels?: Record<string, string> } } | null
  const labels = found?.Config?.Labels ?? {}
  return !found || labels[SESSION_LABEL] === scope.name || labels[COMPOSE_LABEL] === `ddev-${scope.name}`
}

async function confineNetworkMember(body: { Container?: string }, scope: GuardScope, inspect: Inspect) {
  exactly(body, 'Container')
  const id = body.Container ?? ''
  if (!await mayTouch(id, scope, inspect)) throw new Refused(`moving the container ${id} between networks`)
  return body
}

const CONTAINER_ACTIONS = /^(json|start|stop|restart|kill|wait|attach|logs|exec|archive|top|stats|resize|rename)$/
const READS = /^\/(_ping|version|info|containers\/json|networks(\/[^/]+)?|volumes|images\/json|images\/.+\/json|distribution\/.+\/json)$/
// Only what ddev and Compose use. Image builds go through /grpc and /session.
const WRITES = /^\/(grpc|session|images\/create)$/
const STREAMS = /^\/(grpc|session|containers\/[^/]+\/attach|exec\/[^/]+\/start)$/

// Returns how to rewrite the body, or null for a request that may pass as it is.
async function admit(method: string, path: string, scope: GuardScope, inspect: Inspect): Promise<Rewrite | null> {
  if (method === 'POST') {
    if (path === '/containers/create') return confineContainer
    if (path === '/volumes/create') return confineVolume
    if (path === '/networks/create') return confineNetwork
  }
  if (method === 'GET' || method === 'HEAD' ? READS.test(path) : WRITES.test(path)) return null
  const [, exec] = /^\/exec\/([^/]+)\/(?:start|resize|json)$/.exec(path) ?? []
  if (exec) {
    const found = await inspect(`/exec/${exec}/json`) as { ContainerID?: string } | null
    if (!found || await mayTouch(found.ContainerID ?? '', scope, inspect)) return null
  }
  const [, image] = /^\/images\/(.+)$/.exec(path) ?? []
  if (image && method === 'DELETE') {
    // ddev removes what a rebuild left untagged.
    const found = await inspect(`/images/${image}/json`) as { RepoTags?: string[] | null } | null
    if (!found?.RepoTags?.length) return null
  }
  const [, kind, id = '', action = ''] = /^\/(containers|volumes|networks)\/([^/]+)(?:\/([^/]+))?$/.exec(path) ?? []
  const removes = method === 'DELETE' && !action
  if (kind === 'containers' && (removes || CONTAINER_ACTIONS.test(action))) {
    if (await mayTouch(id, scope, inspect)) return action === 'exec' ? confineExec : null
  }
  if (kind === 'volumes' && (removes || method === 'GET') && (owns(scope, id) || (!removes && scope.volumes.includes(id)))) return null
  if (kind === 'networks' && (removes || ['connect', 'disconnect'].includes(action))) {
    const found = await inspect(`/networks/${id}`) as { Name?: string } | null
    if (!found || owns(scope, found.Name ?? '') || (action && found.Name === DDEV_NETWORK)) return action ? confineNetworkMember : null
  }
  throw new Refused(`the Docker request ${method} ${path}`)
}

// Older clients name an API version that would silently ignore a volume's subpath.
const SUBPATH_API = 45

function splitUrl(url: string): { version: string, path: string, query: string } {
  const [, minor, path = '/', query = ''] = /^(?:\/v1\.(\d+))?([^?]*)(\?.*)?$/.exec(url) ?? []
  const plain = posix.normalize(path.replace(/%(2f|3a|40)/gi, decodeURIComponent))
  // Anything else could be a different path for Docker than for the checks here.
  if (!/^[\w./:@+~-]*$/.test(plain)) throw new Refused(`the Docker path ${plain}`)
  return { version: minor ? `/v1.${Math.max(Number(minor), SUBPATH_API)}` : '', path: plain, query }
}

function headerLines(raw: string[]): string {
  return raw.flatMap((name, i) => i % 2 ? [] : [`${name}: ${raw[i + 1]}\r\n`]).join('')
}

// Listens on `socket` until the returned function is called.
export async function startDockerGuard(scope: GuardScope, socket: string, daemon = '/var/run/docker.sock'): Promise<() => void> {
  const inspect = (path: string) => new Promise<unknown>((resolve, reject) => {
    request({ socketPath: daemon, path }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => text += chunk).on('end', () => {
        if (res.statusCode === 200) resolve(JSON.parse(text))
        else if (res.statusCode === 404) resolve(null)
        else reject(new Error(`Docker answered ${res.statusCode} for ${path}`))
      })
    }).on('error', reject).end()
  })

  function checkParameters(req: IncomingMessage, path: string, query: string) {
    // Docker would read parameters from such a body, too.
    if (req.headers['content-type']?.toLowerCase().includes('form-urlencoded')) throw new Refused('a form as a Docker request')
    const params = new URLSearchParams(query)
    if (path === '/images/create' && params.has('fromSrc')) throw new Refused('an imported image')
    // Knecht finds the containers of a session by name.
    const name = params.get('name')?.replace(/^\/+/, '') ?? ''
    if (/^\/containers\/(create|[^/]+\/rename)$/.test(path) && /^(knecht|ddev-)/.test(name) && !owns(scope, name)) throw new Refused(`the container name ${name}`)
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { version, path, query } = splitUrl(req.url ?? '/')
    checkParameters(req, path, query)
    const rewrite = await admit(req.method ?? 'GET', path, scope, inspect)
    const forward = (headers: string[] | Record<string, string | number>, body?: string) => {
      const out = request({ socketPath: daemon, method: req.method, path: `${version}${path}${query}`, headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
        res.flushHeaders()
        answer.pipe(res)
      })
      out.on('error', () => res.destroy())
      res.on('close', () => out.destroy())
      if (body === undefined) req.pipe(out)
      else out.end(body)
    }
    if (!rewrite) return forward(req.rawHeaders)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    const body = JSON.stringify(await rewrite(JSON.parse(text || '{}') as never, scope, inspect))
    forward({ 'Host': 'docker', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, body)
  }

  // Attached streams and image builds: raw bytes in both directions once Docker has agreed to it, not before.
  async function hijack(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    const { version, path, query } = splitUrl(req.url ?? '/')
    if (!STREAMS.test(path) || req.headers['transfer-encoding']) throw new Refused(`the Docker stream ${req.method} ${path}`)
    await admit(req.method ?? 'GET', path, scope, inspect)
    const length = Number(req.headers['content-length'] ?? 0)
    let sent = head
    while (sent.length < length) {
      const [chunk] = await once(client, 'data') as [Buffer]
      sent = Buffer.concat([sent, chunk])
    }
    client.pause()
    // Without a length Node would send an empty chunk, which Docker takes for the start of the stream.
    const headers = req.headers['content-length'] ? req.rawHeaders : [...req.rawHeaders, 'Content-Length', '0']
    const out = request({ socketPath: daemon, method: req.method, path: `${version}${path}${query}`, headers })
    out.on('upgrade', (answer, upstream, first) => {
      client.write(`HTTP/1.1 101 UPGRADED\r\n${headerLines(answer.rawHeaders)}\r\n`)
      client.write(first)
      client.unshift(sent.subarray(length))
      upstream.pipe(client).pipe(upstream)
      upstream.on('error', () => client.destroy())
      client.on('close', () => upstream.destroy())
    })
    out.on('response', (answer) => {
      const kept = answer.rawHeaders.filter((_, i, all) => !/^(connection|keep-alive|transfer-encoding)$/i.test(all[i - i % 2]!))
      client.write(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n${headerLines([...kept, 'Connection', 'close'])}\r\n`)
      answer.pipe(client)
    })
    out.on('error', () => client.destroy())
    out.end(sent.subarray(0, length))
  }

  const answer = (e: unknown) => ({
    status: e instanceof Refused ? 403 : 502,
    body: JSON.stringify({ message: (e as Error).message }),
  })
  const http = createServer({ requestTimeout: 0 }, (req, res) => {
    handle(req, res).catch((e: unknown) => {
      const { status, body } = answer(e)
      req.resume()
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(body)
    })
  })
  http.on('upgrade', (req, client: Socket, head) => {
    hijack(req, client, head).catch((e: unknown) => {
      const { status, body } = answer(e)
      client.end(`HTTP/1.1 ${status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
    })
  })
  // Compose asks for optional gRPC services this way and does without them when they are not implemented.
  const grpc = createHttp2Server((_, res) => res.writeHead(200, { 'content-type': 'application/grpc', 'grpc-status': '12' }).end())

  const clients = new Set<Socket>()
  // A client that has sent everything closes its half and still waits for the output.
  const server = createSocketServer({ allowHalfOpen: true }, (client) => {
    clients.add(client)
    client.on('close', () => clients.delete(client)).on('error', () => client.destroy())
    client.once('data', (first: Buffer) => {
      client.pause()
      ;(first.subarray(0, 4).toString() === 'PRI ' ? grpc : http).emit('connection', client)
      client.unshift(first)
      process.nextTick(() => client.resume())
    })
  })
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 })
  rmSync(socket, { force: true })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, resolve))
  chmodSync(socket, 0o600)
  return () => {
    server.close()
    clients.forEach(client => client.destroy())
  }
}
