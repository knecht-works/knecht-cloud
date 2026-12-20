import { beforeEach, describe, expect, it, vi } from 'vitest'

const docker = vi.hoisted(() => ({ calls: [] as string[][] }))
vi.mock('execa', () => ({
  execa: async (_file: string, args: string[]) => {
    docker.calls.push(args)
    return args[0] === 'ps' ? { stdout: 'db\nweb\n' } : { all: 'mysqld: ready\nmysqld: Out of memory' }
  },
}))

const { listRunServices, serviceLogs } = await import('#server/daemon/sandbox')

beforeEach(() => {
  docker.calls.length = 0
})

describe('service logs', () => {
  it('reads stdout and stderr of the session\'s own service container', async () => {
    expect(await serviceLogs(7, 'db', 50)).toBe('mysqld: ready\nmysqld: Out of memory')
    expect(docker.calls).toEqual([['logs', '--tail', '50', 'ddev-knecht-run-7-db']])
    await serviceLogs(7, 'db', 'all')
    expect(docker.calls[1]).toEqual(['logs', '--tail', 'all', 'ddev-knecht-run-7-db'])
  })

  it('lists stopped containers only when asked', async () => {
    expect(await listRunServices(7)).toEqual(['web', 'db'])
    expect(docker.calls[0]).not.toContain('-a')
    await listRunServices(7, { stopped: true })
    expect(docker.calls[1]!.slice(0, 2)).toEqual(['ps', '-a'])
  })
})
