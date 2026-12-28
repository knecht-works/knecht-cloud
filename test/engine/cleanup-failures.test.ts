import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProject, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'
import { dataDir, projectsDir, sessionArchiveDir, sessionCheckoutDir } from '#server/utils/storage'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))

const { collectGarbage } = await import('#server/daemon/gc')
const { deleteProject } = await import('#server/utils/projects')

function folder(path: string): string {
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'file'), 'x')
  return path
}

// Nobody but root can take a folder out of a write-protected parent.
describe.skipIf(process.getuid?.() === 0)('a checkout that cannot be removed', () => {
  let errors: string

  beforeEach(() => {
    // The cleanup asks docker for everything on the machine, and a developer's own containers are none of its business.
    vi.stubEnv('DOCKER_HOST', 'unix:///nonexistent/docker.sock')
    errors = ''
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors += `${args.join(' ')}\n`
    })
  })

  afterEach(() => {
    chmodSync(projectsDir(), 0o755)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('does not keep the garbage collection from the rest, which names it', async () => {
    const stuck = folder(sessionCheckoutDir(9001))
    const rest = [folder(sessionArchiveDir(9001)), folder(join(dataDir(), 'dumps', '9001')), folder(join(dataDir(), 'shared', '9001'))]
    chmodSync(projectsDir(), 0o555)

    const result = await collectGarbage(['sessions', 'projects'])

    expect(result).toMatchObject({ checkouts: [], archives: ['run-9001'], dumpDirs: ['9001'], sharedDirs: ['9001'] })
    expect(rest.filter(existsSync)).toEqual([])
    expect(errors).toContain(stuck)

    chmodSync(projectsDir(), 0o755)
    expect((await collectGarbage(['sessions'])).checkouts).toEqual(['run-9001'])
    expect(existsSync(stuck)).toBe(false)
  })

  it('does not keep a deleted project from cleaning up its other sessions and folders', async () => {
    const project = makeProject()
    const sessions = [1, 2].map(() => makeSession(project, { envState: 'up' }).id)
    const rest = [folder(join(dataDir(), 'shared', String(project.id)))]
    for (const id of sessions) {
      folder(sessionCheckoutDir(id))
      rest.push(folder(sessionArchiveDir(id)))
      sandbox.stacks.set(id, 'running')
      workspace.running.add(id)
    }
    chmodSync(projectsDir(), 0o555)

    await deleteProject(project.id)

    expect(sandbox.stacks.size).toBe(0)
    expect(workspace.running.size).toBe(0)
    expect(rest.filter(existsSync)).toEqual([])
    for (const id of sessions) expect(errors).toContain(sessionCheckoutDir(id))
  })
})
