import { once } from 'node:events'
import { connect, constants, performServerHandshake, type ClientHttp2Session, type ServerHttp2Session, type ServerHttp2Stream } from 'node:http2'
import type { Duplex } from 'node:stream'

// Image builds speak gRPC to the BuildKit inside of Docker. What a build may ask for is decided on its solve request.

export interface BuildScope {
  images: ImageNames
  /** Builds with the same one share the results and the cache folders of their RUN steps. */
  cacheScope: string
  leaveOut: (what: string) => void
}

export interface ImageNames {
  isOwn: (name: string) => boolean
  /** Of some session or database build. */
  isOwned: (name: string) => boolean
  ownPattern: string
  ownedPattern: string
  /** The name to build an image under. One that does not say whose it is gets replaced. */
  build: (name: string) => string
  /** Where to find an image, which an earlier build may have replaced the name of. */
  find: (name: string) => string
}

// As Docker shortens it.
function familiar(name: string): string {
  const short = name.replace(/^(?:index\.)?docker\.io\//, '').replace(/^library\//, '')
  return /[:@][^/]*$/.test(short) ? short : `${short}:latest`
}

export function imageNames(session: string): ImageNames {
  // ddev adds this to the name of the image that a build starts from.
  const ownPattern = `-${session}(?:-[\\w.-]+)?-built`
  const ownedPattern = '-knecht-(?:run|base)-\\d[\\w.-]*-built'
  const own = new RegExp(`${ownPattern}$`)
  const owned = new RegExp(`${ownedPattern}$`)
  const replaced = new Map<string, string>()
  const isOwn = (name: string) => own.test(name)
  return {
    isOwn,
    isOwned: name => owned.test(name),
    ownPattern,
    ownedPattern,
    build(name) {
      if (isOwn(name)) return name
      const tag = `ddev/session:${familiar(name).replace(/\W+/g, '-').slice(-80).replace(/^-/, '')}-${session}-built`
      replaced.set(familiar(name), tag)
      return tag
    },
    find: name => replaced.get(familiar(name)) ?? name,
  }
}

const { HTTP2_HEADER_PATH, HTTP2_HEADER_STATUS } = constants
const UNIMPLEMENTED = '12'
const PERMISSION_DENIED = '7'

const CALLS = /^\/(moby\.buildkit\.v1\.Control\/(Solve|Status|ListWorkers|Info)|moby\.buildkit\.v1\.frontend\.LLBBridge\/(Ping|ResolveImageConfig|ResolveSourceMeta|Solve|ReadFile|ReadDir|StatFile|Evaluate|Return|Inputs|Warn)|grpc\.health\.v1\.Health\/Check)$/

type Field = { id: number, wire: number, value: Buffer, raw: Buffer }

function varint(bytes: Buffer, at: number): [value: number, next: number] {
  let value = 0
  for (let i = 0; i < 10; i++) {
    const byte = bytes[at + i]
    if (byte === undefined) break
    value += (byte & 0x7f) * 2 ** (7 * i)
    if (byte < 0x80) return [value, at + i + 1]
  }
  throw new Error('The build request is malformed')
}

function* fieldsOf(bytes: Buffer): Generator<Field> {
  let at = 0
  while (at < bytes.length) {
    const [tag, start] = varint(bytes, at)
    const wire = tag % 8
    const [length, from] = wire === 2 ? varint(bytes, start) : [0, start]
    const end = wire === 2 ? from + length : wire === 0 ? varint(bytes, start)[1] : wire === 1 ? start + 8 : wire === 5 ? start + 4 : NaN
    if (!(end <= bytes.length)) throw new Error('The build request is malformed')
    yield { id: Math.floor(tag / 8), wire, value: bytes.subarray(from, end), raw: bytes.subarray(at, end) }
    at = end
  }
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  for (; value > 0x7f; value = Math.floor(value / 128)) bytes.push(value % 128 | 0x80)
  return Buffer.from([...bytes, value])
}

function encodeField(id: number, value: Buffer): Buffer {
  return Buffer.concat([encodeVarint(id * 8 + 2), encodeVarint(value.length), value])
}

function encodeNumber(id: number, value: number): Buffer {
  return Buffer.concat([encodeVarint(id * 8), encodeVarint(value)])
}

function entryOf(bytes: Buffer): [key: string, value: string] {
  const entry = ['', '']
  for (const { id, value } of fieldsOf(bytes)) if (id === 1 || id === 2) entry[id - 1] = value.toString('utf8')
  return entry as [string, string]
}

function encodeEntry(key: string, value: string): Buffer {
  return Buffer.concat([encodeField(1, Buffer.from(key)), encodeField(2, Buffer.from(value))])
}

export class RefusedBuild extends Error {}

const FRONTEND = 'dockerfile.v0'

// A RUN step counts as the same one for everybody unless it runs under another hostname.
// `cmdline` keeps Docker's own Dockerfile frontend in charge, which honors the rest of these.
function forcedOptions(scope: BuildScope): Record<string, string> {
  return {
    'cmdline': FRONTEND,
    'hostname': scope.cacheScope,
    'build-arg:BUILDKIT_SANDBOX_HOSTNAME': scope.cacheScope,
    'build-arg:BUILDKIT_CACHE_MOUNT_NS': scope.cacheScope,
  }
}

const DROPPED_OPTIONS = ['cgroup-parent', 'cache-from', 'cache-imports']

function confineOptions(id: number, options: Buffer[], scope: BuildScope): Buffer[] {
  const given = Object.fromEntries(options.map(entryOf))
  const isHostNetwork = given['force-network-mode'] === 'host'
  if (isHostNetwork) scope.leaveOut('the network mode host of an image build')
  return Object.entries({ ...given, ...forcedOptions(scope) })
    .filter(([key]) => !DROPPED_OPTIONS.includes(key) && !(isHostNetwork && key === 'force-network-mode'))
    .map(([key, value]) => encodeField(id, encodeEntry(key, value)))
}

const [ALLOW, DENY] = [0, 1]
const REGEX = 2

// A build starts from public images and its own ones, and downloads in its RUN steps. The last rule that matches decides.
function sourcePolicy(scope: BuildScope): Buffer {
  const rules: [action: number, pattern: string][] = [
    [DENY, '^(https?|git)://'],
    // BuildKit asks again with the digest it found, and finds one only under the name it belongs to.
    [DENY, `^docker-image://.*${scope.images.ownedPattern}(@.*)?$`],
    [ALLOW, `^docker-image://.*${scope.images.ownPattern}(@.*)?$`],
  ]
  return Buffer.concat([
    encodeNumber(1, 1),
    ...rules.map(([action, pattern]) => encodeField(2, Buffer.concat([
      encodeNumber(1, action),
      encodeField(2, Buffer.concat([encodeField(1, Buffer.from(pattern)), encodeNumber(2, REGEX)])),
    ]))),
  ])
}

const IMAGE_EXPORTS = ['moby', 'docker', 'image']

function confineExport(message: Buffer, scope: BuildScope): Buffer {
  let type = ''
  const attrs: [string, string][] = []
  for (const { id, value } of fieldsOf(message)) {
    if (id === 1) type = value.toString('utf8')
    if (id === 2) attrs.push(entryOf(value))
  }
  if (!IMAGE_EXPORTS.includes(type)) throw new RefusedBuild(`the build output ${type}`)
  return Buffer.concat([
    encodeField(1, Buffer.from(type)),
    ...attrs.filter(([key]) => key === 'name').map(([key, value]) => encodeField(2, encodeEntry(key, value.split(',').map(scope.images.build).join(',')))),
  ])
}

function pickFields(fields: Field[], ids: number[]): Buffer[] {
  return fields.filter(field => ids.includes(field.id)).map(field => field.raw)
}

function valuesOf(fields: Field[], id: number): Buffer[] {
  return fields.filter(field => field.id === id).map(field => field.value)
}

// Without a frontend the request would carry the build steps itself, which nothing here looks into.
function checkFrontend(fields: Field[], id: number, definitions: number[], allowed: string[]): void {
  const frontend = valuesOf(fields, id).at(-1)?.toString('utf8') ?? ''
  if (!allowed.includes(frontend)) throw new RefusedBuild(`the build frontend ${frontend || 'none'}`)
  if (definitions.some(definition => valuesOf(fields, definition).some(value => value.length))) throw new RefusedBuild('build steps from outside of a Dockerfile')
}

export function confineSolve(message: Buffer, scope: BuildScope): Buffer {
  const fields = [...fieldsOf(message)]
  // Buildx starts without one and names it in the solve of the frontend bridge.
  checkFrontend(fields, 6, [2, 10], [FRONTEND, ''])
  return Buffer.concat([
    // Reference, session, frontend, the internal flag, the version.
    ...pickFields(fields, [1, 5, 6, 11, 16]),
    ...confineOptions(7, valuesOf(fields, 7), scope),
    // The cache options: none, but Docker 28 crashes on a request without the field.
    encodeField(8, Buffer.alloc(0)),
    encodeField(12, sourcePolicy(scope)),
    ...valuesOf(fields, 13).map(value => encodeField(13, confineExport(value, scope))),
  ])
}

function confineBridgeSolve(message: Buffer, scope: BuildScope): Buffer {
  const fields = [...fieldsOf(message)]
  checkFrontend(fields, 2, [1, 13], [FRONTEND])
  return Buffer.concat([
    // The frontend, how to return the result, whether to evaluate it.
    ...pickFields(fields, [2, 5, 6, 10, 14]),
    ...confineOptions(3, valuesOf(fields, 3), scope),
  ])
}

const REWRITES: Record<string, (message: Buffer, scope: BuildScope) => Buffer> = {
  '/moby.buildkit.v1.Control/Solve': confineSolve,
  '/moby.buildkit.v1.frontend.LLBBridge/Solve': confineBridgeSolve,
}

const MAX_REQUEST_BYTES = 64 * 1024 * 1024

async function readMessage(stream: ServerHttp2Stream): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk)
    if ((size += chunk.length) > MAX_REQUEST_BYTES) throw new RefusedBuild('a build request of this size')
  }
  const frame = Buffer.concat(chunks)
  // One uncompressed message is all a unary call has.
  if (frame.length < 5 || frame[0] !== 0 || frame.readUInt32BE(1) !== frame.length - 5) throw new RefusedBuild('a build request in this format')
  return frame.subarray(5)
}

function frameOf(message: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(message.length, 1)
  return Buffer.concat([head, message])
}

function answer(stream: ServerHttp2Stream, status: string, message: string): void {
  if (stream.destroyed) return
  stream.respond({ 'content-type': 'application/grpc', 'grpc-status': status, 'grpc-message': encodeURIComponent(message) }, { endStream: true })
}

// Serves gRPC on `client`. Without a `daemon` nothing is implemented, which Compose takes for a Docker without that feature.
export function serveBuilds(client: Duplex, daemon: Duplex | null, scope: BuildScope): ServerHttp2Session {
  const upstream: ClientHttp2Session | null = daemon && connect('http://docker', { createConnection: () => daemon })
  const session = performServerHandshake(client)
  session.on('stream', (stream, headers) => {
    void (async () => {
      const path = String(headers[HTTP2_HEADER_PATH])
      stream.on('error', () => {})
      if (!upstream || !CALLS.test(path)) return answer(stream, UNIMPLEMENTED, `${path} is not available`)
      const rewrite = REWRITES[path]
      const body = rewrite && frameOf(rewrite(await readMessage(stream), scope))
      const out = upstream.request(headers)
      out.on('error', () => stream.close(constants.NGHTTP2_INTERNAL_ERROR))
      stream.on('close', () => out.close(constants.NGHTTP2_CANCEL))
      if (body) out.end(body)
      else stream.pipe(out)
      let trailers = {}
      out.on('trailers', (sent) => {
        trailers = sent
      })
      const [{ [HTTP2_HEADER_STATUS]: status, ...answered }, flags] = await once(out, 'response')
      if (flags & constants.NGHTTP2_FLAG_END_STREAM) return stream.respond({ [HTTP2_HEADER_STATUS]: status, ...answered }, { endStream: true })
      stream.respond({ [HTTP2_HEADER_STATUS]: status, ...answered }, { waitForTrailers: true })
      stream.on('wantTrailers', () => stream.sendTrailers(trailers))
      out.pipe(stream)
    })().catch((e: Error) => {
      answer(stream, PERMISSION_DENIED, `Knecht does not allow this environment ${e.message}`)
    })
  })
  const close = () => {
    session.destroy()
    upstream?.destroy()
    client.destroy()
    daemon?.destroy()
  }
  session.on('close', close).on('error', close)
  upstream?.on('close', close).on('error', close)
  return session
}
