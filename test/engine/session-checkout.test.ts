import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeProject, makeSession } from '../helpers/db'
import { credentialsFor, git, remoteWithMain } from '../helpers/git-remote'

vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))

const { prepareSessionCheckout } = await import('#server/daemon/git')

describe('prepareSessionCheckout', () => {
  it('clones a branch that is on origin', async () => {
    const credentials = credentialsFor(remoteWithMain())
    const project = makeProject()
    const session = makeSession(project)
    const dir = await prepareSessionCheckout(project, session.id, credentials, () => {}, 'pushed')
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('pushed')
    expect(git(dir, 'show', 'HEAD:README.md')).toBe('pushed')
  })
  it('starts a branch that never reached origin from the default branch and says so', async () => {
    const credentials = credentialsFor(remoteWithMain())
    const project = makeProject()
    const session = makeSession(project)
    const log: string[] = []
    const dir = await prepareSessionCheckout(project, session.id, credentials, line => log.push(line), 'never-pushed')
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('never-pushed')
    expect(git(dir, 'show', 'HEAD:README.md')).toBe('main')
    expect(log.join('')).toContain('never-pushed is not on origin')
  })

  it('keeps what DDEV writes into a committed .env.web out of the changes', async () => {
    const remote = remoteWithMain()
    const work = mkdtempSync(join(tmpdir(), 'knecht-work-'))
    git(work, 'clone', '-q', '-b', 'main', remote, '.')
    mkdirSync(join(work, '.ddev'))
    writeFileSync(join(work, '.ddev/.env.web'), 'PRIMARY_SITE_URL=https://shop.ddev.site\n')
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=test', '-c', 'user.email=test@knecht.test', 'commit', '-qm', 'env')
    git(work, 'push', '-q')
    const project = makeProject()
    const dir = await prepareSessionCheckout(project, makeSession(project).id, credentialsFor(remote), () => {})

    writeFileSync(join(dir, '.ddev/.env.web'), 'PRIMARY_SITE_URL=http://127.0.0.1:46577\n')
    writeFileSync(join(dir, 'README.md'), 'changed\n')
    git(dir, 'add', '-A')
    expect(git(dir, 'diff', '--cached', '--name-only')).toBe('README.md')
  })

  it('fails when the base branch is not on origin', async () => {
    const credentials = credentialsFor(remoteWithMain())
    const project = makeProject()
    const session = makeSession(project)
    await expect(prepareSessionCheckout(project, session.id, credentials, () => {}, 'develop', 'develop'))
      .rejects.toThrow('Branch develop does not exist in knecht-works/test-php')
    await expect(prepareSessionCheckout(project, makeSession(project).id, credentials, () => {}, 'never-pushed', 'develop'))
      .rejects.toThrow(/develop not found/)
  })
})
