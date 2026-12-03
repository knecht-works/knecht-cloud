import { beforeEach, describe, expect, it, vi } from 'vitest'

const docker = vi.hoisted(() => ({ state: null as string | null, logs: '', commands: [] as string[] }))
vi.mock('execa', () => ({
  execa: async (_file: string, args: string[]) => {
    docker.commands.push(args[0]!)
    if (args[0] === 'inspect') return docker.state === null ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: `${docker.state}\n` }
    return { exitCode: 0, all: docker.logs }
  },
}))

const { webContainerFailure } = await import('#server/daemon/web-container')
const since = new Date()

beforeEach(() => {
  docker.state = null
  docker.logs = ''
  docker.commands.length = 0
})

describe('webContainerFailure', () => {
  it('says the container ran out of memory when a boot command was killed in it', async () => {
    docker.state = 'true true 0'
    docker.logs = 'nginx: ready\n'
    const report = await webContainerFailure(7, since, { startFailed: false })
    expect(report).toContain('ran out of memory (limit 2g)')
    expect(report).not.toContain('nginx: ready')
  })

  it('logs the output and exit code of a container that stopped', async () => {
    docker.state = 'false false 1'
    docker.logs = 'php-fpm: ERROR: failed to open configuration file\n'
    const report = await webContainerFailure(7, since, { startFailed: false })
    expect(report).toContain('The web container stopped (exit code 1)')
    expect(report).toContain('Web container output (last lines)\nphp-fpm: ERROR: failed to open configuration file')
  })

  it('logs the output of a container ddev could not get healthy', async () => {
    docker.state = 'true false 0'
    docker.logs = 'nginx: [emerg] unknown directive\n'
    const report = await webContainerFailure(7, since, { startFailed: true })
    expect(report).toContain('nginx: [emerg] unknown directive')
    expect(report).not.toContain('stopped')
  })

  it('stays quiet when a boot command failed in a healthy container', async () => {
    docker.state = 'true false 0'
    expect(await webContainerFailure(7, since, { startFailed: false })).toBe('')
    expect(docker.commands).toEqual(['inspect'])
  })

  it('stays quiet when there is no web container', async () => {
    expect(await webContainerFailure(7, since, { startFailed: true })).toBe('')
  })
})
