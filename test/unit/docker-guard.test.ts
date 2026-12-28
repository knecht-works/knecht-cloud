import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { connect as connectHttp2, performServerHandshake } from 'node:http2'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { startDockerGuard } from '#server/daemon/docker-guard'

const NAME = 'knecht-run-5'
const CONTAINERS: Record<string, Record<string, string>> = {
  own: { 'com.docker.compose.project': `ddev-${NAME}` },
  other: { 'com.docker.compose.project': 'ddev-knecht-run-50' },
  dashboard: {},
}
const IMAGES: Record<string, string[]> = {
  'redis': ['redis:latest', 'cache:v1-knecht-run-50-built'],
  'untagged': [],
  'redis@sha256:1': [],
  'sha256:50': ['web:v1-knecht-run-50-built'],
  'web:v1-knecht-run-50-built': ['web:v1-knecht-run-50-built'],
  [`web:v1-${NAME}-built`]: [`web:v1-${NAME}-built`],
}

let dir: string
let checkout: string
let received: { url: string, body: string }[]
let solved: Buffer[]
let notes: string[]

// Answers like Docker does, and keeps what reaches it.
function startDaemon(): Server {
  const daemon = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const reply = (status: number, body: object) => {
      res.statusCode = status
      res.end(JSON.stringify(body))
    }
    const [, kind, id = ''] = /^\/(containers|exec|images|networks)\/([^?]+?)(\/json)?$/.exec(req.url!) ?? []
    if (req.method === 'GET') {
      if (kind === 'containers' && id in CONTAINERS) return reply(200, { Id: id, Config: { Labels: CONTAINERS[id] } })
      if (kind === 'exec') return reply(200, { ContainerID: id })
      if (kind === 'networks') return reply(200, { Name: id })
      if (kind === 'images' && id in IMAGES) return reply(200, { RepoTags: IMAGES[id], RepoDigests: id.includes('@') ? [id] : [] })
      if (kind) return reply(404, {})
    }
    received.push({ url: req.url!, body: Buffer.concat(chunks).toString() })
    reply(201, {})
  })
  daemon.on('upgrade', (req, socket: Socket, head: Buffer) => {
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    socket.unshift(head)
    if (!req.url!.endsWith('/grpc')) {
      let input = ''
      return socket.on('data', (data: Buffer) => input += data).on('end', () => setTimeout(() => socket.end(input), 20))
    }
    performServerHandshake(socket).on('stream', async (stream) => {
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(chunk as Buffer)
      solved.push(Buffer.concat(chunks))
      stream.respond({ 'content-type': 'application/grpc' }, { waitForTrailers: true })
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }))
      stream.end()
    })
  })
  return daemon
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kg-'))
  checkout = join(dir, 'run-5')
  mkdirSync(join(checkout, '.ddev'), { recursive: true })
  mkdirSync(join(dir, 'shared'))
  received = []
  solved = []
  notes = []
  const daemon = startDaemon()
  await new Promise<void>(resolve => daemon.listen(join(dir, 'd.sock'), resolve))
  const close = await startDockerGuard({
    name: NAME,
    checkout,
    shared: join(dir, 'shared'),
    tools: join(dir, 'tools'),
    packageCache: 'knecht-package-cache-3',
    note: text => notes.push(text),
  }, join(dir, 'g.sock'), join(dir, 'd.sock'))
  return () => {
    close()
    daemon.close()
  }
})

function call(method: string, path: string, body?: unknown): Promise<{ status: number, message?: string }> {
  return new Promise((resolve, reject) => {
    request({ socketPath: join(dir, 'g.sock'), method, path }, async (res) => {
      let text = ''
      for await (const chunk of res) text += chunk
      resolve({ status: res.statusCode!, message: (JSON.parse(text || '{}') as { message?: string }).message })
    }).on('error', reject).end(body === undefined ? undefined : JSON.stringify(body))
  })
}

const SERVICE = { 'com.docker.compose.project': `ddev-${NAME}` }
const create = (HostConfig: unknown, rest: object = {}) => call('POST', '/v1.44/containers/create?name=x', { Image: 'redis', Labels: SERVICE, HostConfig, ...rest })

interface Created { Image: string, Labels: Record<string, string>, HostConfig: Record<string, unknown> & { Mounts: Record<string, unknown>[] }, NetworkingConfig: { EndpointsConfig: Record<string, unknown> } }
const created = () => JSON.parse(received.at(-1)!.body) as Created

describe('the containers of an environment', () => {
  it('get what a ddev project asks for', async () => {
    const answer = await create({
      Memory: 1,
      CapAdd: ['SYS_PTRACE'],
      NetworkMode: `ddev-${NAME}_default`,
      MaskedPaths: null,
      LogConfig: { Type: 'json-file' },
      PortBindings: { '80/tcp': [{ HostIp: '', HostPort: '8080' }] },
      Binds: [`${checkout}:/var/www/html:rw`, `${dir}/tools/opencode:/usr/local/bin/opencode`, 'knecht-package-cache-3:/cache', `${NAME}-mariadb:/var/lib/mysql`],
    }, { Labels: { ...SERVICE, 'com.ddev.site-name': NAME } })
    expect(answer.status).toBe(201)
    expect(created()).toMatchObject({
      Image: 'redis',
      Labels: { 'com.ddev.site-name': NAME },
      HostConfig: {
        Memory: 1,
        CapAdd: ['SYS_PTRACE'],
        NetworkMode: `ddev-${NAME}_default`,
        PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
        Mounts: [
          { Type: 'bind', Source: checkout, Target: '/var/www/html', ReadOnly: false },
          { Type: 'bind', Target: '/usr/local/bin/opencode', ReadOnly: true },
          { Type: 'volume', Source: 'knecht-package-cache-3' },
          { Type: 'volume', Source: `${NAME}-mariadb` },
        ],
      },
    })
    expect(notes).toEqual([])
  })

  it('mount the folders below the checkout and the persistent folders through a volume of the session', async () => {
    await create({ Binds: [`${checkout}/.ddev/redis:/etc/redis:ro`, `${dir}/shared/uploads:/var/www/html/uploads`] })
    // Under an API version that knows subpaths.
    expect(received.at(-1)!.url).toBe('/v1.45/containers/create?name=x')
    expect(created().HostConfig.Mounts).toMatchObject([
      { Type: 'volume', Source: `${NAME}-checkout`, Target: '/etc/redis', ReadOnly: true, VolumeOptions: { Subpath: '.ddev/redis', DriverConfig: { Options: { device: checkout } } } },
      { Type: 'volume', Source: `${NAME}-shared`, VolumeOptions: { Subpath: 'uploads', DriverConfig: { Options: { device: join(dir, 'shared') } } } },
    ])
  })

  it.each<[string, object, string]>([
    ['a folder outside of the repo', { Binds: ['/srv/app:/x'] }, 'the mount of /srv/app at /x'],
    ['a folder next to the checkout', { Binds: ['CHECKOUT/../run-50:/x'] }, 'the mount of CHECKOUT/../run-50 at /x'],
    ['a checkout whose name only starts the same', { Binds: ['CHECKOUT0:/x'] }, 'the mount of CHECKOUT0 at /x'],
    ['a link that leaves the checkout', { Binds: ['CHECKOUT/link:/x'] }, 'the mount of CHECKOUT/link at /x'],
    ['an option of the host', { Privileged: true }, 'the option Privileged'],
    ['an option nobody has looked at', { SomethingNew: 'on' }, 'the option SomethingNew'],
    ['another spelling of an option', { privileged: true }, 'the option privileged'],
    ['a capability', { CapAdd: ['CAP_SYS_ADMIN'] }, 'the capability CAP_SYS_ADMIN'],
    ['the processes of the host', { PidMode: 'host' }, 'the PID mode host'],
    ['the network of the host', { NetworkMode: 'host' }, 'the network mode host'],
    ['a security option', { SecurityOpt: ['seccomp=unconfined'] }, 'the security option seccomp=unconfined'],
    ['the options of a volume driver', { Mounts: [{ Type: 'volume', Source: `${NAME}-x`, Target: '/x', VolumeOptions: { DriverConfig: { Options: { device: '/srv' } } } }] }, `the driver options of the volume ${NAME}-x`],
  ])('start without %s, and the log says so', async (_, host, left) => {
    symlinkSync(tmpdir(), join(checkout, 'link'))
    const answer = await create(JSON.parse(JSON.stringify(host).replaceAll('CHECKOUT', checkout)))
    expect(answer.status).toBe(201)
    expect(notes).toEqual([expect.stringContaining(`Left out ${left.replaceAll('CHECKOUT', checkout)}: `)])
    const { HostConfig } = created()
    expect(HostConfig.Mounts.every(mount => mount.Type === 'volume')).toBe(true)
    expect(JSON.stringify(HostConfig)).not.toMatch(/privileged|SomethingNew|SYS_ADMIN|"host"|seccomp|srv/i)
  })

  it('get a volume and a network of their own for the names every project uses', async () => {
    await create({ Binds: ['ddev-global-cache:/mnt/cache', 'knecht-run-50-mariadb:/x'], NetworkMode: 'ddev_default' }, { NetworkingConfig: { EndpointsConfig: { ddev_default: {} } } })
    const { HostConfig, NetworkingConfig } = created()
    expect(HostConfig.Mounts.map(mount => mount.Source)).toEqual([`${NAME}_ddev-global-cache`, `${NAME}_knecht-run-50-mariadb`])
    // By which they are removed with the session.
    expect(HostConfig.Mounts[0]!.VolumeOptions).toMatchObject({ Labels: SERVICE })
    expect([HostConfig.NetworkMode, ...Object.keys(NetworkingConfig.EndpointsConfig)]).toEqual([`ddev-${NAME}_default`, `ddev-${NAME}_default`])
  })

  it.each<[string, object, object?]>([
    ['the volumes of another container', { VolumesFrom: ['dashboard'] }],
    ['the network of another container', { NetworkMode: 'container:dashboard' }],
    ['the network of another session', { NetworkMode: 'ddev-knecht-run-50_default' }],
    ['a second network of another session', {}, { NetworkingConfig: { EndpointsConfig: { 'ddev-knecht-run-50_default': {} } } }],
    ['an image of another session', {}, { Image: 'web:v1-knecht-run-50-built' }],
    ['an image of another session by its id', {}, { Image: 'sha256:50' }],
  ])('are refused with %s', async (_, host, rest) => {
    expect(await create(host, rest)).toMatchObject({ status: 403, message: expect.stringContaining('Knecht does not allow this environment') })
    expect(received).toEqual([])
  })

  it('start from a public image by its digest, but not from one that no longer has a name', async () => {
    expect((await create({}, { Image: 'redis@sha256:1' })).status).toBe(201)
    expect((await create({}, { Image: 'untagged' })).status).toBe(404)
    expect(received).toHaveLength(1)
  })

  it('never carry the label of another session', async () => {
    await create({}, { Labels: { ...SERVICE, 'com.ddev.site-name': 'knecht-run-50' } })
    expect(created().Labels['com.ddev.site-name']).toBe('')
  })
})

describe('the Docker requests of an environment', () => {
  it.each<[string, string, unknown?]>([
    ['POST', '/containers/other/exec', { Cmd: ['env'] }],
    ['GET', '/containers/dashboard/json'],
    ['DELETE', '/containers/other'],
    ['POST', '/containers/own/update', {}],
    ['DELETE', '/containers/other%3F'],
    ['POST', '/networks/ddev-knecht-run-50_default/connect', { Container: 'own' }],
    ['POST', `/networks/ddev-${NAME}_default/connect`, { Container: 'other' }],
    ['DELETE', '/volumes/knecht-package-cache-3'],
    ['POST', '/plugins/pull'],
    ['POST', '/containers/create?name=ddev-knecht-run-50-web', {}],
    ['POST', '/containers/own/rename?name=ddev-knecht-run-50-web'],
    ['POST', '/exec/other/start', {}],
    ['GET', '/events'],
    ['POST', '/build?t=web'],
    ['POST', '/images/redis/tag?repo=web'],
    ['POST', '/images/load'],
    ['POST', '/images/create?fromSr%63=http://x&repo=web'],
    ['DELETE', '/images/redis'],
    ['POST', '/volumes/prune'],
  ])('refuse %s %s', async (method, path, body) => {
    expect((await call(method, path, body)).status).toBe(403)
    expect(received).toEqual([])
  })

  it('reach the containers, networks and volumes of the project', async () => {
    for (const [method, path, body] of [
      ['POST', '/containers/own/exec', { Cmd: ['ls'] }],
      ['POST', '/containers/own/start'],
      ['DELETE', '/containers/own'],
      ['POST', '/networks/create', { Name: `ddev-${NAME}_default`, Driver: 'bridge' }],
      ['POST', `/networks/ddev-${NAME}_default/connect`, { Container: 'own' }],
      ['POST', '/volumes/create', { Name: `${NAME}-mariadb` }],
      ['GET', '/containers/json?all=1'],
      ['POST', '/images/create?fromImage=redis'],
      ['POST', '/exec/own/start', {}],
      ['POST', `/containers/create?name=ddev-${NAME}-redis`, { Image: 'redis' }],
      ['POST', '/containers/create?name=start-chown-abc', { Image: `web:v1-${NAME}-built` }],
      ['DELETE', '/images/untagged'],
    ] as const) expect((await call(method, path, body)).status, path).toBe(201)
  })

  it.each([
    ['', { 'works.knecht.session=knecht-run-5': true }],
    ['{"label":{"a=b":true}}', { 'a=b': true, 'works.knecht.session=knecht-run-5': true }],
    ['{"label":["a=b"]}', ['a=b', 'works.knecht.session=knecht-run-5']],
    ['{"name":["web"]}', ['works.knecht.session=knecht-run-5']],
  ])('list only the containers of the session, with the filters %s', async (filters, label) => {
    await call('GET', `/containers/json?all=1${filters && `&filters=${encodeURIComponent(filters)}`}`)
    const query = new URL(received[0]!.url, 'http://d').searchParams
    expect(query.get('all')).toBe('1')
    expect(JSON.parse(query.get('filters')!)).toEqual({ ...JSON.parse(filters || '{}'), label })
  })

  it('create a network that is removed with the session, whatever its labels say', async () => {
    await call('POST', '/networks/create', { Name: `${NAME}-extra` })
    expect(JSON.parse(received[0]!.body).Labels).toMatchObject(SERVICE)
  })

  it('create a volume of their own under the name of another session, without driver options', async () => {
    await call('POST', '/volumes/create', { Name: 'knecht-run-50-mariadb', DriverOpts: { device: '/srv' }, driveropts: { device: '/srv' } })
    expect(JSON.parse(received[0]!.body)).toMatchObject({ Name: `${NAME}_knecht-run-50-mariadb`, Driver: 'local' })
    expect(received[0]!.body).not.toContain('srv')
  })

  it('hand an upload into a container on unchanged', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: join(dir, 'g.sock'), method: 'PUT', path: '/containers/own/archive?path=%2F' }, res => resolve(res.resume().statusCode!)).on('error', reject)
      req.write('first ')
      setTimeout(() => req.end('second'), 20)
    })
    expect(status).toBe(201)
    expect(received).toEqual([{ url: '/containers/own/archive?path=%2F', body: 'first second' }])
  })

  it('deliver the output of an attached stream after the client stopped sending, and only of the project', async () => {
    const attach = (id: string) => new Promise<string>((resolve, reject) => {
      const req = request({ socketPath: join(dir, 'g.sock'), method: 'POST', path: `/containers/${id}/attach`, headers: { Connection: 'Upgrade', Upgrade: 'tcp' } })
      req.on('upgrade', (_, socket) => {
        let output = ''
        socket.on('data', (data: Buffer) => output += data).on('close', () => resolve(output))
        socket.end('ping')
      })
      req.on('response', res => resolve(String(res.statusCode))).on('error', reject).end()
    })
    expect(await attach('own')).toBe('ping')
    expect(await attach('other')).toBe('403')
  })

  it('hand the body of a stream on in one piece, and end one that never arrives', async () => {
    const start = (length: number, ...parts: string[]) => new Promise<string>((resolve, reject) => {
      const socket = connect(join(dir, 'g.sock'))
      let text = ''
      socket.on('data', (data: Buffer) => text += data).on('close', () => resolve(text)).on('error', reject)
      socket.write(`POST /exec/own/start HTTP/1.1\r\nHost: d\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: ${length}\r\n\r\n`)
      parts.forEach((part, i) => setTimeout(() => socket.write(part), 20 * (i + 1)))
      setTimeout(() => socket.end(), 20 * (parts.length + 1))
    })
    expect(await start(2, '{', '}ping')).toMatch(/^HTTP\/1.1 101 .*\r\n\{\}ping$/s)
    expect(await start(2, '{')).toContain('ended too early')
    expect(await start(2 ** 40)).toContain('403')
  })

  it('stay requests when one only claims to become a stream', async () => {
    const output = await new Promise<string>((resolve, reject) => {
      const socket = connect(join(dir, 'g.sock'))
      let text = ''
      socket.on('data', (data: Buffer) => text += data).on('close', () => resolve(text)).on('error', reject)
      socket.write('GET /_ping HTTP/1.1\r\nHost: d\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\nPOST /containers/create HTTP/1.1\r\nHost: d\r\nContent-Length: 2\r\n\r\n{}')
    })
    expect(output).toContain('403')
    expect(received).toEqual([])
  })
})

const field = (id: number, value: string | Buffer) => Buffer.concat([Buffer.from([id * 8 + 2, Buffer.byteLength(value)]), Buffer.from(value)])
const entry = (key: string, value: string) => Buffer.concat([field(1, key), field(2, value)])
const imageExport = (name: string) => field(13, Buffer.concat([field(1, 'moby'), field(2, entry('name', name))]))

async function build(method: string, message: Buffer): Promise<string | undefined> {
  const socket = await new Promise<Socket>((resolve, reject) => {
    request({ socketPath: join(dir, 'g.sock'), method: 'POST', path: '/grpc', headers: { Connection: 'Upgrade', Upgrade: 'h2c' } }).on('upgrade', (_, socket, first) => {
      socket.unshift(first)
      resolve(socket as Socket)
    }).on('error', reject).end()
  })
  const session = connectHttp2('http://d', { createConnection: () => socket })
  const head = Buffer.alloc(5)
  head.writeUInt32BE(message.length, 1)
  try {
    return await new Promise((resolve, reject) => {
      const stream = session.request({ ':method': 'POST', ':path': `/moby.buildkit.v1.${method}`, 'content-type': 'application/grpc' })
      stream.on('response', headers => headers['grpc-status'] && resolve(String(headers['grpc-status'])))
      stream.on('trailers', trailers => resolve(String(trailers['grpc-status']))).on('error', reject).resume()
      stream.end(Buffer.concat([head, message]))
    })
  }
  finally {
    session.destroy()
  }
}

describe('the image builds of an environment', () => {
  it('keep the name ddev gives an image, and find an image under any other name again', async () => {
    expect(await build('Control/Solve', Buffer.concat([field(1, 'ref'), imageExport(`web:v1-${NAME}-built`)]))).toBe('0')
    expect(solved[0]!.includes(entry('name', `web:v1-${NAME}-built`))).toBe(true)

    await build('Control/Solve', imageExport('acme/search:1'))
    expect(solved[1]!.includes(entry('name', 'acme/search:1'))).toBe(false)
    await create({}, { Image: 'acme/search:1' })
    expect(created().Image).toMatch(new RegExp(`acme-search-1-${NAME}-built$`))
    expect(solved[1]!.includes(created().Image)).toBe(true)
  })

  it('get a valid name however long theirs is', async () => {
    await build('Control/Solve', imageExport(`ghcr.io/acme/${'a'.repeat(72)}:latest`))
    expect(/ddev\/session:(.+?-built)/.exec(solved[0]!.toString('latin1'))![1]).toMatch(/^\w[\w.-]{0,127}$/)
  })

  it('start from public images and those of the session, and download only in their steps', async () => {
    await build('Control/Solve', field(1, 'ref'))
    const text = solved[0]!.toString('latin1')
    // Five bytes before the pattern of a rule comes its action: 1 denies.
    const rules = [...text.matchAll(/\^[ -~]+/g)].map(({ 0: pattern, index }) => ({ source: new RegExp(pattern), denies: text.charCodeAt(index - 5) === 1 }))
    const isAllowed = (source: string) => !rules.findLast(rule => rule.source.test(source))?.denies
    expect(rules.length).toBeGreaterThan(0)
    expect([
      'docker-image://docker.io/library/redis:7@sha256:1',
      `docker-image://docker.io/ddev/web:v1-${NAME}-built`,
      'docker-image://docker.io/ddev/web:v1-knecht-run-50-built',
      'docker-image://docker.io/ddev/web:v1-knecht-run-50-built@sha256:1',
      `docker-image://docker.io/ddev/web:v1-${NAME}-built@sha256:1`,
      'https://example.com/file',
      'git://example.com/repo.git',
    ].map(isAllowed)).toEqual([true, true, false, false, true, false, false])
  })

  it('always carry cache options, even empty ones, which Docker 28 relies on', async () => {
    await build('Control/Solve', field(1, 'ref'))
    expect(solved[0]!.includes(field(8, ''))).toBe(true)
  })

  it('share their steps and cache folders within the project only', async () => {
    await build('frontend.LLBBridge/Solve', Buffer.concat([field(2, 'dockerfile.v0'), field(3, entry('hostname', 'x')), field(3, entry('build-arg:BUILDKIT_CACHE_MOUNT_NS', 'x')), field(3, entry('build-arg:VERSION', '2'))]))
    expect(solved[0]!.includes(entry('build-arg:VERSION', '2'))).toBe(true)
    for (const option of ['hostname', 'build-arg:BUILDKIT_CACHE_MOUNT_NS']) {
      expect(solved[0]!.includes(entry(option, 'knecht-package-cache-3')), option).toBe(true)
      expect(solved[0]!.includes(entry(option, 'x')), option).toBe(false)
    }
  })

  it('run without the network of the host, and the log says so', async () => {
    await build('frontend.LLBBridge/Solve', Buffer.concat([field(2, 'dockerfile.v0'), field(3, entry('force-network-mode', 'host'))]))
    expect(solved[0]!.includes('force-network-mode')).toBe(false)
    expect(notes).toEqual([expect.stringContaining('Left out the network mode host of an image build: ')])
  })

  it.each<[string, string, Buffer]>([
    ['another output than an image', 'Control/Solve', field(13, field(1, 'local'))],
    ['another frontend', 'frontend.LLBBridge/Solve', field(2, 'gateway.v0')],
    ['steps without a Dockerfile', 'Control/Solve', field(2, field(1, 'step'))],
    ['a request nobody has looked at', 'Control/Prune', Buffer.alloc(0)],
  ])('are refused with %s', async (_, method, message) => {
    expect(await build(method, message)).not.toBe('0')
    expect(solved).toEqual([])
  })
})
