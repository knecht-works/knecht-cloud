import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[][] = []
let failChmod = false

vi.mock('execa', () => ({
  execa: vi.fn(async (_cmd: string, args: string[]) => {
    calls.push(args)
    if (args.includes('chmod') && failChmod) throw new Error('pull failed')
    if (args[0] === 'version') return { stdout: JSON.stringify({ raw: { web: 'ddev/ddev-webserver:v1.25.6' } }) }
    return { stdout: '' }
  }),
}))

async function freshEnsure() {
  vi.resetModules()
  return (await import('#server/daemon/sandbox')).ensurePackageCache
}

describe('ensurePackageCache', () => {
  beforeEach(() => {
    calls.length = 0
    failChmod = false
  })

  it('opens an existing root-owned volume after a failed chmod', async () => {
    const ensurePackageCache = await freshEnsure()
    failChmod = true
    await expect(ensurePackageCache(3)).rejects.toThrow('pull failed')
    failChmod = false
    calls.length = 0
    await ensurePackageCache(3)
    expect(calls.filter(c => c.includes('chmod'))).toHaveLength(1)
  })
})
