import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { KNECHT_CONFIG_FILE, sharedWebImage, startEnvStack } from '#server/daemon/sandbox'
import { sessionCheckoutDir } from '#server/utils/storage'

// A docker and a ddev on the PATH that keep their images as files, and refuse to start on one that is missing.
// ddev itself runs in a container, so `docker run` ends up in the fake one, in the folder it was given.
const DOCKER = `#!/bin/sh
case "$1 $2" in
  "run --rm")
    while [ $# -gt 0 ]; do
      case "$1" in
        -w) cd "$2"; shift ;;
        --) shift; exec ddev "$@" ;;
      esac
      shift
    done ;;
  "image inspect") [ -e "$HOST/images/$3" ] ;;
  "build -t")
    cat > /dev/null
    echo "$3" >> "$HOST/builds"
    while [ -e "$HOST/block" ]; do sleep 0.02; done
    [ ! -e "$HOST/broken" ] && touch "$HOST/images/$3" ;;
esac
`
const DDEV = `#!/bin/sh
case "$1" in
  version) echo '{"raw":{"web":"ddev/ddev-webserver:v1.25.6"}}' ;;
  start)
    image=$(sed -n 's/^webimage: //p' .ddev/${KNECHT_CONFIG_FILE})
    [ -z "$image" ] || [ -e "$HOST/images/$image" ] || { echo "no image $image" >&2; exit 1; }
    echo "$image" >> "$HOST/started" ;;
esac
`

let host: string
const lines = (file: string) => existsSync(join(host, file)) ? readFileSync(join(host, file), 'utf8').split('\n').slice(0, -1) : []

function checkout(sessionId: number, webimage?: string): string {
  const ddevDir = join(sessionCheckoutDir(sessionId), '.ddev')
  mkdirSync(ddevDir, { recursive: true })
  const file = join(ddevDir, KNECHT_CONFIG_FILE)
  writeFileSync(file, `name: knecht-run-${sessionId}\n${webimage ? `webimage: ${webimage}\n` : ''}host_db_port: "1"\n`)
  return file
}

vi.mock('#server/stores/sessions', () => ({ getSessionRow: () => ({ projectId: 1 }) }))

beforeEach(() => {
  host = mkdtempSync(join(tmpdir(), 'knecht-host-'))
  mkdirSync(join(host, 'images'))
  for (const [name, script] of [['docker', DOCKER], ['ddev', DDEV]] as const) {
    writeFileSync(join(host, name), script)
    chmodSync(join(host, name), 0o755)
  }
  vi.stubEnv('HOST', host)
  vi.stubEnv('PATH', `${host}${delimiter}${process.env.PATH}`)
  return () => vi.unstubAllEnvs()
})

describe('shared web image', () => {
  it('is built once for stacks that start at the same time, and not again after that', async () => {
    const image = await sharedWebImage()
    for (const id of [1, 2, 3]) checkout(id, image)
    await Promise.all([startEnvStack(1), startEnvStack(2)])
    await startEnvStack(3)
    expect(lines('builds')).toEqual([image])
    expect(lines('started')).toEqual([image, image, image])
  })

  it('is built again after a failed build, and after somebody removed it', async () => {
    const image = await sharedWebImage()
    checkout(1, image)
    writeFileSync(join(host, 'broken'), '')
    await expect(startEnvStack(1)).rejects.toThrow()
    rmSync(join(host, 'broken'))
    await startEnvStack(1)
    rmSync(join(host, 'images', image))
    await startEnvStack(1)
    expect(lines('started')).toEqual([image, image])
  })

  it('replaces the version of before an update that a checkout still names', async () => {
    const image = await sharedWebImage()
    const config = checkout(1, 'knecht-web:v1.25.5-gone')
    await startEnvStack(1)
    expect(lines('started')).toEqual([image])
    expect(parse(readFileSync(config, 'utf8'))).toEqual({ name: 'knecht-run-1', webimage: image, host_db_port: '1' })
  })

  it('is not built for a stack that does not use it', async () => {
    checkout(1)
    await startEnvStack(1)
    expect(lines('started')).toEqual([''])
    expect(readdirSync(join(host, 'images'))).toEqual([])
  })

  it('does not hold up a cancelled start, and still gets finished for the others', async () => {
    const image = await sharedWebImage()
    checkout(1, image)
    checkout(2, image)
    writeFileSync(join(host, 'block'), '')
    const cancel = new AbortController()
    const cancelled = startEnvStack(1, () => {}, cancel.signal)
    const waiting = startEnvStack(2)
    await vi.waitFor(() => expect(lines('builds')).toHaveLength(1))
    cancel.abort(new Error('Cancelled'))
    await expect(cancelled).rejects.toThrow('Cancelled')
    rmSync(join(host, 'block'))
    await waiting
    expect(lines('builds')).toHaveLength(1)
    expect(lines('started')).toEqual([image])
  })
})
