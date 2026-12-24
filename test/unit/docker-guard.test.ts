import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startDockerGuard } from '#server/daemon/docker-guard'

const NAME = 'knecht-run-5'
const CONTAINERS: Record<string, Record<string, string>> = {
  own: { 'com.docker.compose.project': `ddev-${NAME}` },
  other: { 'com.docker.compose.project': 'ddev-knecht-run-50' },
  dashboard: {},
}

let dir: string
let checkout: string
let daemon: Server
let received: { url: string, body: string }[]
let close: () => void

// Answers like Docker does, and keeps what reaches it.
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kg-'))
  checkout = join(dir, 'run-5')
  mkdirSync(join(checkout, '.ddev'), { recursive: true })
  mkdirSync(join(dir, 'shared'))
  received = []
  daemon = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const container = /^\/containers\/(\w+)\/json$/.exec(req.url!)?.[1]
    if (container && container in CONTAINERS) return res.end(JSON.stringify({ Config: { Labels: CONTAINERS[container] } }))
    if (req.url === '/networks/ddev_default') return res.end(JSON.stringify({ Name: 'ddev_default' }))
    if (req.url === '/networks/foreign') return res.end(JSON.stringify({ Name: 'ddev-knecht-run-50_default' }))
    const exec = /^\/exec\/(\w+)\/json$/.exec(req.url!)?.[1]
    if (exec) return res.end(JSON.stringify({ ContainerID: exec }))
    const image = /^\/images\/(\w+)\/json$/.exec(req.url!)?.[1]
    if (image && req.method === 'GET') return res.end(JSON.stringify({ RepoTags: image === 'untagged' ? [] : [`${image}:latest`] }))
    // No container is called prune: that must not count as one nobody owns.
    if (/^\/(containers\/(prune|gone)\/json|networks\/prune)$/.test(req.url!) && req.method === 'GET') {
      res.statusCode = 404
      return res.end('{}')
    }
    received.push({ url: req.url!, body: Buffer.concat(chunks).toString() })
    res.statusCode = 201
    res.end('{}')
  })
  daemon.on('upgrade', (req, socket, head: Buffer) => {
    if (req.url!.includes('gone')) {
      socket.write('HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}')
      return socket.on('data', (data: Buffer) => received.push({ url: 'smuggled', body: data.toString() })).unshift(head)
    }
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    socket.unshift(head)
    socket.on('data', (data: Buffer) => setTimeout(() => socket.end(data), 20))
  })
  await new Promise<void>(resolve => daemon.listen(join(dir, 'd.sock'), resolve))
  close = await startDockerGuard({
    name: NAME,
    checkout,
    writable: [{ dir: checkout, volume: `${NAME}-checkout` }, { dir: join(dir, 'shared'), volume: `${NAME}-shared` }],
    readable: [join(dir, 'tools')],
    volumes: ['knecht-package-cache'],
  }, join(dir, 'g.sock'), join(dir, 'd.sock'))
})

afterEach(() => {
  close()
  daemon.close()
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

const create = (HostConfig: unknown, rest: object = {}) => call('POST', '/v1.44/containers/create?name=x', { Image: 'redis', HostConfig, ...rest })
const created = () => JSON.parse(received.at(-1)!.body) as { Image: string, HostConfig: { Mounts: Record<string, unknown>[], Memory: number } }

describe('docker guard', () => {
  it('creates a container with the mounts a ddev project has', async () => {
    const answer = await create({
      Memory: 1,
      CapAdd: ['SYS_PTRACE'],
      NetworkMode: `ddev-${NAME}_default`,
      MaskedPaths: null,
      LogConfig: { Type: 'json-file' },
      Binds: [`${checkout}:/var/www/html:rw`, `${dir}/tools/opencode:/usr/local/bin/opencode`, 'knecht-package-cache:/cache', `${NAME}-mariadb:/var/lib/mysql`],
    }, { Labels: { 'com.ddev.site-name': NAME } })
    expect(answer.status).toBe(201)
    expect(created()).toMatchObject({
      Image: 'redis',
      HostConfig: {
        Memory: 1,
        Mounts: [
          { Type: 'bind', Source: checkout, Target: '/var/www/html', ReadOnly: false },
          { Type: 'bind', Target: '/usr/local/bin/opencode', ReadOnly: true },
          { Type: 'volume', Source: 'knecht-package-cache' },
          { Type: 'volume', Source: `${NAME}-mariadb` },
        ],
      },
    })
  })

  it('leaves a path inside a folder the sandbox writes to Docker to resolve, whatever it is by then', async () => {
    symlinkSync('/', join(dir, 'shared', 'up'))
    await create({ Binds: [`${checkout}/.ddev/redis:/etc/redis:ro`, `${dir}/shared/up/etc:/var/www/html/up/etc`] })
    // `POST` under an API version that knows subpaths.
    expect(received.at(-1)!.url).toBe('/v1.45/containers/create?name=x')
    expect(created().HostConfig.Mounts).toMatchObject([
      { Type: 'volume', Source: `${NAME}-checkout`, Target: '/etc/redis', ReadOnly: true, VolumeOptions: { Subpath: '.ddev/redis', DriverConfig: { Options: { device: checkout } } } },
      { Type: 'volume', Source: `${NAME}-shared`, VolumeOptions: { Subpath: 'up/etc', DriverConfig: { Options: { device: join(dir, 'shared') } } } },
    ])
    expect(existsSync(join(checkout, '.ddev', 'redis'))).toBe(true)
  })

  it.each<[string, object, object?]>([
    ['a host path', { Binds: ['/etc:/x'] }],
    ['a host path in the long form', { Mounts: [{ Type: 'bind', Source: '/', Target: '/x' }] }],
    ['the Docker socket', { Binds: ['/var/run/docker.sock:/var/run/docker.sock'] }],
    ['a path that climbs out of the checkout', { Binds: ['CHECKOUT/../run-50:/x'] }],
    ['a checkout whose name only starts the same', { Binds: ['CHECKOUT0:/x'] }],
    ['the database of another session', { Binds: ['knecht-run-50-mariadb:/x'] }],
    ['a volume that is a host path', { Mounts: [{ Type: 'volume', Source: `${NAME}-x`, Target: '/x', VolumeOptions: { DriverConfig: { Name: 'local', Options: { type: 'none', o: 'bind', device: '/' } } } }] }],
    ['the volumes of another container', { VolumesFrom: ['dashboard'] }],
    ['a privileged container', { Privileged: true }],
    ['a dangerous capability', { CapAdd: ['CAP_SYS_ADMIN'] }],
    ['a device', { Devices: [{ PathOnHost: '/dev/sda' }] }],
    ['the host\'s processes', { PidMode: 'host' }],
    ['the host\'s network', { NetworkMode: 'host' }],
    ['another container\'s network', { NetworkMode: 'container:dashboard' }],
    ['no seccomp profile', { SecurityOpt: ['seccomp=unconfined'] }],
    ['unmasked system paths', { MaskedPaths: [] }],
    ['an option nobody has looked at', { SomethingNew: 'on' }],
    ['another spelling of a field Docker reads the same', {}, { hostconfig: { Privileged: true } }],
    ['another spelling of an option that counts when it is empty', { maskedpaths: [], ReadonlyPaths: null }],
    ['another spelling inside a mount', { Mounts: [{ Type: 'volume', Source: `${NAME}-x`, source: 'knecht-run-50-mariadb', Target: '/x' }] }],
    ['a second network of another session', {}, { NetworkingConfig: { EndpointsConfig: { 'ddev-knecht-run-50_default': {} } } }],
    ['the label of another session', {}, { Labels: { 'com.ddev.site-name': 'knecht-run-50' } }],
  ])('refuses %s', async (_, host, rest) => {
    const answer = await create(JSON.parse(JSON.stringify(host).replaceAll('CHECKOUT', checkout)), rest)
    expect(answer).toMatchObject({ status: 403, message: expect.stringContaining('Knecht does not allow this environment') })
    expect(received).toEqual([])
  })

  it.each<[string, string, unknown?]>([
    ['POST', '/containers/other/exec', { Cmd: ['env'] }],
    ['POST', '/containers/dashboard/exec', { Cmd: ['env'] }],
    ['GET', '/containers/other/json'],
    ['DELETE', '/containers/other'],
    ['POST', '/containers/own/exec', { Privileged: true }],
    ['POST', '/containers/own/update', {}],
    ['POST', '/containers/x/../create', { HostConfig: { Privileged: true } }],
    ['DELETE', '/containers/other%3F'],
    ['POST', '/containers/create%3Fx/start', { HostConfig: { Privileged: true } }],
    ['POST', '/networks/foreign/connect', { Container: 'own' }],
    ['POST', '/networks/ddev_default/connect', { Container: 'other' }],
    ['POST', '/networks/ddev_default/disconnect', { Container: 'dashboard' }],
    ['POST', '/networks/ddev_default/disconnect', { Container: 'own', container: 'dashboard' }],
    ['POST', '/volumes/create', { Name: `${NAME}-x`, driveropts: { type: 'none', o: 'bind', device: '/' } }],
    ['POST', '/networks/create', { Name: `ddev-${NAME}_x`, Driver: 'macvlan' }],
    ['POST', '/volumes/create', { Name: `${NAME}-x`, DriverOpts: { type: 'none', o: 'bind', device: '/' } }],
    ['DELETE', '/volumes/knecht-run-50-mariadb'],
    ['DELETE', '/volumes/knecht-package-cache'],
    ['POST', '/plugins/pull'],
    ['POST', '/containers/create?name=ddev-knecht-run-50-web', {}],
    ['POST', '/containers/create?name=%2Fknecht-run-50-workspace', {}],
    ['POST', '/containers/own/rename?name=ddev-knecht-run-50-web'],
    ['POST', '/exec/other/start', {}],
    ['GET', '/exec/other/json'],
    ['GET', '/events'],
    ['POST', '/build?t=knecht-web&networkmode=host'],
    ['POST', '/images/redis/tag?repo=knecht-web'],
    ['POST', '/images/load'],
    ['POST', '/images/create?fromSr%63=http://x&repo=knecht-web'],
    ['DELETE', '/images/shared'],
    ['POST', '/containers/prune'],
    ['POST', '/networks/prune'],
    ['POST', '/volumes/prune'],
  ])('refuses %s %s', async (method, path, body) => {
    expect((await call(method, path, body)).status).toBe(403)
    expect(received).toEqual([])
  })

  it('lets a project use its own containers, networks and volumes', async () => {
    for (const [method, path, body] of [
      ['POST', '/containers/own/exec', { Cmd: ['ls'] }],
      ['DELETE', '/containers/own'],
      ['POST', '/networks/create', { Name: `ddev-${NAME}_default`, Driver: 'bridge' }],
      ['POST', '/networks/ddev_default/connect', { Container: 'own' }],
      ['POST', '/volumes/create', { Name: `${NAME}-mariadb` }],
      ['GET', '/containers/json?all=1'],
      ['POST', '/images/create?fromImage=redis'],
      ['POST', '/exec/own/start', {}],
      ['POST', `/containers/create?name=ddev-${NAME}-redis`, {}],
      ['POST', '/containers/create?name=start-chown-abc', {}],
      ['DELETE', '/images/untagged'],
      ['GET', '/images/ghcr.io%2Facme%2Fredis%3A7/json'],
    ] as const) expect((await call(method, path, body)).status, path).toBe(201)
  })

  it('hands an upload into a container on unchanged', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: join(dir, 'g.sock'), method: 'PUT', path: '/containers/own/archive?path=%2F' }, res => resolve(res.resume().statusCode!)).on('error', reject)
      req.write('first ')
      setTimeout(() => req.end('second'), 20)
    })
    expect(status).toBe(201)
    expect(received).toEqual([{ url: '/containers/own/archive?path=%2F', body: 'first second' }])
  })

  it('delivers the output of an attached stream after the client stopped sending, and only of the project', async () => {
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

  it('stays in between when a request only claims to become a stream', async () => {
    const exchange = (first: string) => new Promise<string>((resolve, reject) => {
      const socket = connect(join(dir, 'g.sock'))
      let output = ''
      socket.on('data', (data: Buffer) => output += data).on('close', () => resolve(output)).on('error', reject)
      socket.write(`${first} HTTP/1.1\r\nHost: d\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\nPOST /containers/create HTTP/1.1\r\nHost: d\r\nContent-Length: 2\r\n\r\n{}`)
    })
    expect(await exchange('GET /_ping')).toContain('403')
    // Docker answers an attach to a container that is gone without turning into a stream.
    expect(await exchange('POST /containers/gone/attach')).toContain('404')
    expect(received).toEqual([])
  })
})
