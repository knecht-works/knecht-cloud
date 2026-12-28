import { chmodSync, mkdirSync, rmSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSocketServer, type Socket } from 'node:net'
import { dirname, posix } from 'node:path'
import { imageNames, serveBuilds } from '#server/daemon/docker-guard-build'
import { ensureConfined } from '#server/utils/confined-fs'

// Everything that starts the containers of a session talks to Docker through this proxy, so an environment stays
// inside of its own project. The decision is made on the request and not on the files it comes from, because the
// session can change those at any time. What an environment cannot have is left out, and the log says so. Only
// a request about something that belongs to somebody else is refused.

export interface GuardScope {
  /** The session's ddev project name. Its containers, networks, volumes and images carry it. */
  name: string
  checkout: string
  /** The project's persistent folders. */
  shared: string
  tools: string
  /** The volume with the project's package caches. */
  packageCache: string
  note: (text: string) => void
}

class Refused extends Error {
  constructor(what: string) {
    super(`Knecht does not allow this environment ${what}`)
  }
}

class Missing extends Error {}

export const SESSION_LABEL = 'works.knecht.session'
const COMPOSE_LABEL = 'com.docker.compose.project'
const DDEV_LABEL = 'com.ddev.site-name'
// ddev puts every project on this network.
const DDEV_NETWORK = 'ddev_default'

type Json = Record<string, unknown>

// Docker ignores the case of a field, so only fields picked by their exact name may reach it.
function pick(from: unknown, ...fields: string[]): Json {
  return Object.fromEntries(fields.flatMap(field => from && Object.hasOwn(from, field) ? [[field, (from as Json)[field]]] : []))
}

function isEmpty(value: unknown): boolean {
  return !value || (typeof value === 'object' && !Object.keys(value).length)
}

const CONTAINER_FIELDS = [
  'Hostname', 'Domainname', 'User', 'AttachStdin', 'AttachStdout', 'AttachStderr', 'ExposedPorts', 'Tty', 'OpenStdin', 'StdinOnce', 'Env', 'Cmd', 'Healthcheck',
  'ArgsEscaped', 'Volumes', 'WorkingDir', 'Entrypoint', 'StopSignal', 'StopTimeout', 'Shell',
]
const HOST_FIELDS = [
  'Memory', 'MemorySwap', 'MemoryReservation', 'MemorySwappiness', 'NanoCpus', 'CpuShares', 'CpuPeriod', 'CpuQuota', 'CpusetCpus', 'CpusetMems', 'PidsLimit', 'Ulimits',
  'ShmSize', 'BlkioWeight', 'RestartPolicy', 'AutoRemove', 'Dns', 'DnsOptions', 'DnsSearch', 'ExtraHosts', 'GroupAdd', 'Init', 'ReadonlyRootfs', 'Tmpfs', 'Sysctls', 'CapDrop',
]
// What a container can lose without a word: Docker fills these in by itself.
const SILENT_FIELDS = new Set(['ConsoleSize', 'OomScoreAdj', 'PublishAllPorts', 'CgroupnsMode', 'Annotations', 'Links', 'MaskedPaths', 'ReadonlyPaths'])
const CAPABILITIES = new Set([
  'AUDIT_WRITE', 'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'MKNOD', 'NET_BIND_SERVICE', 'NET_RAW', 'SETFCAP', 'SETGID', 'SETPCAP', 'SETUID', 'SYS_CHROOT',
  // ddev's web and db containers ask for the first two, search engines for the last.
  'SYS_PTRACE', 'SYS_NICE', 'IPC_LOCK',
])
const LOG_DRIVERS = ['json-file', 'local', 'none']

interface Mount {
  Type?: string
  Source?: string
  Target?: string
  ReadOnly?: boolean
  VolumeOptions?: { NoCopy?: boolean, Subpath?: string, Labels?: Json, DriverConfig?: unknown }
  TmpfsOptions?: unknown
}

interface HostConfig {
  Binds?: string[] | null
  Mounts?: Mount[] | null
  CapAdd?: string[] | null
  SecurityOpt?: string[] | null
  NetworkMode?: string
  IpcMode?: string
  PidMode?: string
  VolumesFrom?: string[] | null
  LogConfig?: { Type?: string } | null
  PortBindings?: Record<string, unknown[] | null> | null
}

function parseBind(bind: string): Mount {
  const [first = '', second, options = ''] = bind.split(':')
  const [source, target] = second === undefined ? ['', first] : [first, second]
  return { Type: source.startsWith('/') ? 'bind' : 'volume', Source: source, Target: target, ReadOnly: options.split(',').includes('ro') }
}

type Inspect = (path: string) => Promise<Json | null>

interface Admitted {
  path: string
  query?: URLSearchParams
  rewrite?: (body: Json) => Json | Promise<Json>
}

function createRules(scope: GuardScope, inspect: Inspect) {
  const project = `ddev-${scope.name}`
  const network = `${project}_default`
  const images = imageNames(scope.name)
  const said = new Set<string>()

  function leaveOut(what: string, why = 'an environment stays inside of its own project'): void {
    if (said.has(what)) return
    said.add(what)
    scope.note(`Left out ${what}: ${why}`)
  }

  function owns(name: string): boolean {
    const own = name.replace(/^ddev-/, '')
    return own === scope.name || own.startsWith(`${scope.name}-`) || own.startsWith(`${scope.name}_`)
  }

  // A name every project uses, like the one of ddev's cache, means a volume of the session's own.
  function volumeName(name: string): string {
    return owns(name) || name === scope.packageCache ? name : `${scope.name}_${name}`
  }

  function networkName(name: string): string {
    if (name === DDEV_NETWORK) return network
    if (!owns(name)) throw new Refused(`the network ${name}`)
    return name
  }

  // An image can bring labels of its own, which these overwrite.
  function labels(from: unknown): Json {
    const given = (from ?? {}) as Json
    const own = (label: string) => typeof given[label] === 'string' && owns(given[label]) ? given[label] : ''
    return { ...given, [COMPOSE_LABEL]: own(COMPOSE_LABEL), [DDEV_LABEL]: own(DDEV_LABEL), [SESSION_LABEL]: scope.name }
  }

  async function ownContainer(id: string): Promise<string> {
    const found = await inspect(`/containers/${encodeURIComponent(id)}/json`) as { Id: string, Config?: { Labels?: Record<string, string> } } | null
    if (!found) throw new Missing(`No such container: ${id}`)
    const its = found.Config?.Labels ?? {}
    if (its[SESSION_LABEL] !== scope.name && its[COMPOSE_LABEL] !== project) throw new Refused(`the container ${id}`)
    return found.Id
  }

  async function usableImage(name: string): Promise<string> {
    const image = images.find(name)
    if (!/^[\w./:@+-]+$/.test(image) || image.includes('..')) throw new Refused(`the image ${name}`)
    const found = await inspect(`/images/${image}/json`) as { RepoTags?: string[] | null, RepoDigests?: string[] | null } | null
    const tags = found?.RepoTags ?? []
    // What a rebuild left without a name does not say whose it is.
    if (found && !tags.length && !found.RepoDigests?.length) throw new Missing(`No such image: ${name}`)
    // Two builds can end in the same image, and one of them can be the public one.
    const isForeign = images.isOwned(image) ? !images.isOwn(image) : tags.length > 0 && tags.every(images.isOwned) && !tags.some(images.isOwn)
    if (isForeign) throw new Refused(`the image ${name}`)
    return image
  }

  function mount(given: Mount): Mount | null {
    const target = pick(given, 'Target', 'ReadOnly')
    if (given.Type === 'tmpfs') return { Type: 'tmpfs', ...target, ...pick(given, 'TmpfsOptions') }
    const source = given.Source ?? ''
    if (given.Type === 'volume') {
      if (!isEmpty(given.VolumeOptions?.DriverConfig)) leaveOut(`the driver options of the volume ${source}`)
      // Docker creates a volume that is not there yet with these labels.
      const options = { ...pick(given.VolumeOptions, 'NoCopy', 'Subpath'), Labels: labels({ [COMPOSE_LABEL]: project }) }
      return { Type: 'volume', Source: source && volumeName(source), ...target, VolumeOptions: options }
    }
    const path = posix.normalize(source).replace(/(.)\/$/, '$1')
    if (given.Type === 'bind' && path === scope.checkout) return { Type: 'bind', Source: path, ...target }
    if (given.Type === 'bind' && path.startsWith(`${scope.tools}/`)) return { Type: 'bind', Source: path, ...target, ReadOnly: true }
    const [folder, dir] = [['checkout', scope.checkout], ['shared', scope.shared]].find(([, dir]) => path.startsWith(`${dir}/`)) ?? []
    const subpath = dir && path.slice(dir.length + 1)
    if (given.Type !== 'bind' || !subpath || !ensureConfined(dir, subpath)) {
      leaveOut(`the mount of ${source} at ${given.Target}`, 'only folders of the repo can be mounted')
      return null
    }
    // Docker resolves the path below a volume without ever leaving the volume, wherever a link in it points.
    return {
      Type: 'volume',
      Source: `${scope.name}-${folder}`,
      ...target,
      VolumeOptions: {
        Subpath: subpath,
        NoCopy: true,
        Labels: labels({ [COMPOSE_LABEL]: project }),
        DriverConfig: { Name: 'local', Options: { type: 'none', o: 'bind', device: dir } },
      },
    }
  }

  function endpoints(given: unknown): Json {
    const kept: Record<string, { Aliases?: string[], Links?: string[] }> = {}
    for (const [name, settings] of Object.entries((given ?? {}) as Json)) {
      const { Aliases, Links } = pick(settings, 'Aliases', 'Links') as { Aliases?: string[] | null, Links?: string[] | null }
      const prior = kept[networkName(name)]
      kept[networkName(name)] = { Aliases: [...prior?.Aliases ?? [], ...Aliases ?? []], Links: [...prior?.Links ?? [], ...Links ?? []] }
    }
    return kept
  }

  async function namespace(mode: string | undefined, allowed: string[], what: string): Promise<string> {
    if (mode?.startsWith('container:')) return `container:${await ownContainer(mode.slice('container:'.length))}`
    if (!mode || allowed.includes(mode)) return mode ?? ''
    leaveOut(`the ${what} ${mode}`)
    return ''
  }

  // The network of the session takes the place of Docker's default one and the host's. ddev's helpers need none at all.
  async function networkMode(mode: string | undefined, isService: boolean): Promise<string> {
    if (!mode || ['default', 'bridge', 'host'].includes(mode)) {
      if (mode === 'host') leaveOut('the network mode host')
      return isService ? network : 'none'
    }
    return mode === 'none' || mode.startsWith('container:') ? namespace(mode, ['none'], '') : networkName(mode)
  }

  function allowed(values: string[] | null | undefined, isAllowed: (value: string) => boolean, what: string): string[] {
    const [kept = [], left = []] = [true, false].map(ok => (values ?? []).filter(value => isAllowed(value) === ok))
    left.forEach(value => leaveOut(`the ${what} ${value}`))
    return kept
  }

  async function hostConfig(given: Json, isService: boolean): Promise<Json> {
    const { Binds, Mounts, CapAdd, SecurityOpt, NetworkMode, IpcMode, PidMode, VolumesFrom, LogConfig, PortBindings, ...rest } = given as HostConfig & Json
    for (const [field, value] of Object.entries(rest)) {
      if (!HOST_FIELDS.includes(field) && !SILENT_FIELDS.has(field) && !isEmpty(value)) leaveOut(`the option ${field}`)
    }
    return {
      ...pick(rest, ...HOST_FIELDS),
      CapAdd: allowed(CapAdd, cap => CAPABILITIES.has(cap.toUpperCase().replace(/^CAP_/, '')), 'capability'),
      SecurityOpt: allowed(SecurityOpt, option => /^no-new-privileges(?:[:=]true)?$/.test(option), 'security option'),
      IpcMode: await namespace(IpcMode, ['none', 'private', 'shareable'], 'IPC mode'),
      PidMode: await namespace(PidMode, [], 'PID mode'),
      NetworkMode: await networkMode(NetworkMode, isService),
      VolumesFrom: await Promise.all((VolumesFrom ?? []).map(async (from) => {
        const [id = '', ...access] = from.split(':')
        return [await ownContainer(id), ...access].join(':')
      })),
      ...(LOG_DRIVERS.includes(LogConfig?.Type ?? '') && { LogConfig: pick(LogConfig, 'Type', 'Config') }),
      PortBindings: Object.fromEntries(Object.entries(PortBindings ?? {}).map(([port, bindings]) => [port, (bindings ?? []).map(() => ({ HostIp: '127.0.0.1', HostPort: '' }))])),
      Mounts: [...(Binds ?? []).map(parseBind), ...(Mounts ?? [])].map(mount).filter(m => m !== null),
    }
  }

  async function container(given: Json): Promise<Json> {
    const its = labels(given.Labels)
    return {
      ...pick(given, ...CONTAINER_FIELDS),
      Image: await usableImage(String(given.Image)),
      Labels: its,
      HostConfig: await hostConfig((given.HostConfig ?? {}) as Json, its[COMPOSE_LABEL] !== ''),
      NetworkingConfig: { EndpointsConfig: endpoints((given.NetworkingConfig as Json | undefined)?.EndpointsConfig) },
    }
  }

  function volume(given: Json): Json {
    const name = String(given.Name ?? '')
    if (!isEmpty(given.DriverOpts) || !['', 'local'].includes(String(given.Driver ?? ''))) leaveOut(`the driver of the volume ${name}`)
    return { Name: name && volumeName(name), Driver: 'local', Labels: { ...labels(given.Labels), [COMPOSE_LABEL]: project } }
  }

  function createdNetwork(given: Json): Json {
    const name = String(given.Name ?? '')
    if (!['', 'default', 'bridge'].includes(String(given.Driver ?? '')) || !isEmpty(given.Options)) leaveOut(`the driver of the network ${name}`)
    if (!isEmpty((given.IPAM as Json | undefined)?.Config)) leaveOut(`the address range of the network ${name}`)
    // ddev creates its network again when somebody cleaned it up.
    if (name === DDEV_NETWORK) return { Name: name, Driver: 'bridge', Labels: labels(given.Labels) }
    return { ...pick(given, 'Internal'), Name: networkName(name), Driver: 'bridge', Labels: { ...labels(given.Labels), [COMPOSE_LABEL]: project } }
  }

  // Knecht finds the containers of a session by their name.
  function containerName(query: URLSearchParams): URLSearchParams {
    const name = query.get('name')?.replace(/^\/+/, '') ?? ''
    if (/^(knecht|ddev-)/.test(name) && !owns(name)) throw new Refused(`the container name ${name}`)
    return query
  }

  // The list would show the commands and labels of everything else, too.
  function ownContainers(query: URLSearchParams): URLSearchParams {
    const filters = JSON.parse(query.get('filters') ?? '{}') as Record<string, string[] | Record<string, boolean>>
    const own = `${SESSION_LABEL}=${scope.name}`
    // Docker takes the values as lists or as maps, but not both in one request.
    const label = Object.values(filters).some(Array.isArray) ? [...(filters.label ?? []) as string[], own] : { ...filters.label, [own]: true }
    query.set('filters', JSON.stringify({ ...filters, label }))
    return query
  }

  // What ddev, the hooks of the repo and Compose ask for. Image builds go through /grpc and /session.
  async function admit(method: string, path: string, query: URLSearchParams): Promise<Admitted> {
    const reads = method === 'GET' || method === 'HEAD'
    const refused = new Refused(`the Docker request ${method} ${path}`)
    if (reads && /^\/(_ping|version|info|networks(\/[^/]+)?|volumes|images\/json)$/.test(path)) return { path }
    if (reads && path === '/containers/json') return { path, query: ownContainers(query) }
    if (method === 'POST') {
      if (path === '/grpc' || path === '/session') return { path }
      if (path === '/containers/create') return { path, query: containerName(query), rewrite: container }
      if (path === '/volumes/create') return { path, rewrite: volume }
      if (path === '/networks/create') return { path, rewrite: createdNetwork }
      if (path === '/images/create' && query.get('fromImage') && !query.has('fromSrc')) return { path }
    }

    const [, image, what] = /^\/images\/(.+?)(\/json)?$/.exec(path) ?? []
    if (image && what && reads) return { path: `/images/${await usableImage(image)}/json` }
    if (image && !what && method === 'DELETE') {
      // ddev removes what a rebuild left without a name.
      const found = await inspect(`/images/${image}/json`) as { RepoTags?: string[] | null } | null
      if (found?.RepoTags?.length) throw refused
      return { path }
    }

    const [, kind, id = '', action = ''] = /^\/(containers|exec|volumes|networks)\/([^/]+)(?:\/([^/]+))?$/.exec(path) ?? []
    if (kind === 'volumes' && !action && (reads || method === 'DELETE')) {
      const name = volumeName(decodeURIComponent(id))
      if (reads || name !== scope.packageCache) return { path: `/volumes/${encodeURIComponent(name)}` }
    }
    if (kind === 'exec' && /^(start|resize|json)$/.test(action)) {
      const found = await inspect(`/exec/${id}/json`) as { ContainerID: string } | null
      if (!found) throw new Missing(`No such exec instance: ${id}`)
      await ownContainer(found.ContainerID)
      return { path }
    }
    if (kind === 'containers' && (action ? /^(json|start|stop|restart|kill|wait|attach|logs|exec|archive|top|stats|resize|rename)$/.test(action) : method === 'DELETE')) {
      const own = `/containers/${await ownContainer(decodeURIComponent(id))}`
      if (!action) return { path: own }
      return {
        path: `${own}/${action}`,
        ...(action === 'rename' && { query: containerName(query) }),
        ...(action === 'exec' && { rewrite: (body: Json) => pick(body, 'AttachStdin', 'AttachStdout', 'AttachStderr', 'DetachKeys', 'Tty', 'ConsoleSize', 'Env', 'Cmd', 'User', 'WorkingDir') }),
      }
    }
    if (kind === 'networks' && (action ? method === 'POST' && /^(connect|disconnect)$/.test(action) : method === 'DELETE')) {
      const found = await inspect(`/networks/${id}`) as { Name: string } | null
      if (!found) throw new Missing(`network ${id} not found`)
      if (!owns(found.Name)) throw new Refused(`the network ${found.Name}`)
      if (!action) return { path }
      return {
        path,
        rewrite: async body => ({ ...pick(body, 'Force'), Container: await ownContainer(String(body.Container)), EndpointConfig: pick(body.EndpointConfig, 'Aliases', 'Links') }),
      }
    }
    throw refused
  }

  return { admit, builds: { images, cacheScope: scope.packageCache, leaveOut } }
}

// Older clients name an API version that would silently ignore the path below a volume.
const SUBPATH_API = 45
const STREAMS = /^\/(grpc|session|containers\/[^/]+\/attach|exec\/[^/]+\/start)$/
const MAX_BODY_BYTES = 16 * 1024 * 1024

function splitUrl(url: string): { version: string, path: string, query: URLSearchParams } {
  const [, minor, path = '/', query = ''] = /^(?:\/v1\.(\d+))?([^?]*)(\?.*)?$/.exec(url) ?? []
  const plain = posix.normalize(path.replace(/%(2f|3a|40)/gi, decodeURIComponent))
  // Anything else could be another path for Docker than it is for the rules.
  if (!/^[\w./:@+~-]*$/.test(plain)) throw new Refused(`the Docker path ${plain}`)
  return { version: minor ? `/v1.${Math.max(Number(minor), SUBPATH_API)}` : '', path: plain, query: new URLSearchParams(query) }
}

function headerLines(raw: string[]): string {
  return raw.flatMap((name, i) => i % 2 ? [] : [`${name}: ${raw[i + 1]}\r\n`]).join('')
}

// Listens on `socket` until the returned function is called.
export async function startDockerGuard(scope: GuardScope, socket: string, daemon = '/var/run/docker.sock'): Promise<() => void> {
  const { admit, builds } = createRules(scope, path => new Promise((resolve, reject) => {
    request({ socketPath: daemon, path }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => text += chunk).on('end', () => {
        if (res.statusCode === 200) resolve(JSON.parse(text))
        else if (res.statusCode === 404) resolve(null)
        else reject(new Error(`Docker answered ${res.statusCode} for ${path}`))
      })
    }).on('error', reject).end()
  }))

  async function admitted(req: IncomingMessage): Promise<{ to: string, path: string, rewrite: Admitted['rewrite'] }> {
    // Docker would read parameters from such a body, too.
    if (req.headers['content-type']?.toLowerCase().includes('form-urlencoded')) throw new Refused('a form as a Docker request')
    const { version, path, query } = splitUrl(req.url ?? '/')
    const { path: to, rewrite } = await admit(req.method ?? 'GET', path, query)
    return { to, path: `${version}${to}${query.size ? `?${query}` : ''}`, rewrite }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { path, rewrite } = await admitted(req)
    // Node would send a request of unknown length as one with a body.
    const hasBody = 'content-length' in req.headers || 'transfer-encoding' in req.headers
    const forward = (headers: string[] | Record<string, string | number>, body?: string) => {
      const out = request({ socketPath: daemon, method: req.method, path, headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
        res.flushHeaders()
        answer.pipe(res)
      })
      out.on('error', () => res.destroy())
      res.on('close', () => out.destroy())
      if (body === undefined && hasBody) req.pipe(out)
      else out.end(body)
    }
    if (!rewrite) return forward(hasBody ? req.rawHeaders : [...req.rawHeaders, 'Content-Length', '0'])
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req as AsyncIterable<Buffer>) {
      chunks.push(chunk)
      if ((size += chunk.length) > MAX_BODY_BYTES) throw new Refused('a Docker request of this size')
    }
    const body = JSON.stringify(await rewrite(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Json))
    forward({ 'Host': 'docker', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, body)
  }

  // Attached streams and image builds: raw bytes in both directions once Docker has agreed to it, not before.
  async function hijack(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    const { to, path, rewrite } = await admitted(req)
    if (rewrite || req.headers['transfer-encoding'] || !STREAMS.test(to)) throw new Refused(`the Docker stream ${req.method} ${path}`)
    const length = Number(req.headers['content-length'] ?? 0)
    if (length > MAX_BODY_BYTES) throw new Refused('a Docker request of this size')
    let sent = head
    if (sent.length < length) {
      for await (const chunk of client.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        sent = Buffer.concat([sent, chunk])
        if (sent.length >= length) break
      }
      if (sent.length < length) throw new Error('The Docker request ended too early')
    }
    client.pause()
    // Without a length Node would send an empty chunk, which Docker takes for the start of the stream.
    const headers = req.headers['content-length'] ? req.rawHeaders : [...req.rawHeaders, 'Content-Length', '0']
    const out = request({ socketPath: daemon, method: req.method, path, headers })
    out.on('upgrade', (answer, upstream, first) => {
      client.write(`HTTP/1.1 101 UPGRADED\r\n${headerLines(answer.rawHeaders)}\r\n`)
      client.unshift(sent.subarray(length))
      upstream.unshift(first)
      if (to === '/grpc') return void serveBuilds(client, upstream, builds)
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

  const failure = (e: unknown) => ({
    status: e instanceof Refused ? 403 : e instanceof Missing ? 404 : 502,
    body: JSON.stringify({ message: (e as Error).message }),
  })
  const http = createServer({ requestTimeout: 0 }, (req, res) => {
    handle(req, res).catch((e: unknown) => {
      const { status, body } = failure(e)
      req.resume()
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(body)
    })
  })
  http.on('upgrade', (req, client: Socket, head) => {
    hijack(req, client, head).catch((e: unknown) => {
      const { status, body } = failure(e)
      client.end(`HTTP/1.1 ${status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
    })
  })

  const clients = new Set<Socket>()
  // A client that has sent everything closes its half and still waits for the output.
  const server = createSocketServer({ allowHalfOpen: true }, (client) => {
    clients.add(client)
    client.on('close', () => clients.delete(client)).on('error', () => client.destroy())
    client.once('data', (first: Buffer) => {
      client.pause()
      client.unshift(first)
      // The start of HTTP/2: Compose asks for gRPC services that this Docker then does not have.
      if (first.subarray(0, 4).toString() === 'PRI ') return void serveBuilds(client, null, builds)
      http.emit('connection', client)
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
