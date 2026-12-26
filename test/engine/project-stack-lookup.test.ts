import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '#server/db/schema'
import { onTopics } from '#server/utils/live'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'

const projectMeta = vi.fn()
const fileShas = vi.fn().mockRejectedValue(new Error('GitHub is down'))
vi.mock('#server/git', () => ({ gitProvider: () => ({ projectMeta, fileShas, repoUrl: () => '' }) }))

const list = (await import('#server/api/projects/index.get')).default
const detail = (await import('#server/api/projects/[id].get')).default
const security = (await import('#server/api/projects/[id]/security/index.get')).default
const { onDefaultBranchPush, onSecurityChecksChanged, replanStale } = await import('#server/utils/security')
const { deleteProjectCascade, getProject, requireProject, updateProjectConfig } = await import('#server/stores/projects')

const meta = {
  framework: 'laravel',
  frameworkVersion: '11.1',
  ddevEnv: { webserver: null, phpVersion: '8.3', dbType: null, dbVersion: null, nodeVersion: null, packageManager: null },
}

type Listed = Pick<Project, 'id' | 'framework' | 'frameworkVersion'>
const load = async () => (await callRoute(list, { method: 'GET' })).json as Listed[]
const open = async (id: number) => (await callRoute(detail, { method: 'GET', route: '/projects/:id', path: `/projects/${id}` })).json as Listed

const openSecurity = (id: number) => callRoute(security, { method: 'GET', route: '/projects/:id/security', path: `/projects/${id}/security` })

const lookups = (id: number) => projectMeta.mock.calls.filter(([p]) => p.id === id).length

function pendingLookup() {
  const { promise, resolve, reject } = Promise.withResolvers<typeof meta>()
  projectMeta.mockReturnValueOnce(promise)
  return { resolve: () => resolve(meta), reject: () => reject(new Error('GitHub is down')) }
}

let topics: string[] = []
let off = () => {}
beforeEach(() => {
  topics = []
  off = onTopics(batch => topics.push(...batch))
})

const created: number[] = []
function unknownProject() {
  const project = makeProject()
  created.push(project.id)
  return project
}
afterEach(() => {
  off()
  vi.useRealTimers()
  for (const id of created.splice(0)) deleteProjectCascade(id, [])
  projectMeta.mockReset()
  fileShas.mockClear()
})

describe('looking up the stack of a project', () => {
  it('answers the list and the project while the provider is silent, with one lookup for all requests', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()

    const answers = await Promise.all([load(), load(), load(), open(project.id)])

    expect(answers[0]!.find(p => p.id === project.id)).toMatchObject({ framework: null })
    expect(answers[3]).toMatchObject({ framework: null })
    expect(lookups(project.id)).toBe(1)
    lookup.resolve()
    await vi.waitFor(() => expect(requireProject(project.id).framework).toBe('laravel'))
  })

  it('announces the stored result once, and the reload it causes starts nothing', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()
    await load()
    topics = []

    lookup.resolve()
    await vi.waitFor(() => expect(topics).toEqual(expect.arrayContaining(['projects', `project:${project.id}`])))

    expect((await load()).find(p => p.id === project.id)).toMatchObject({ framework: 'laravel', frameworkVersion: '11.1' })
    expect(lookups(project.id)).toBe(1)
  })

  it('tries a failed lookup again after five minutes, never while one is still running', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()
    vi.useFakeTimers({ toFake: ['Date'] })
    await load()

    vi.setSystemTime(Date.now() + 60 * 60_000)
    await load()
    expect(lookups(project.id)).toBe(1)

    lookup.reject()
    await new Promise(resolve => setTimeout(resolve, 20))
    await load()
    vi.setSystemTime(Date.now() + 4 * 60_000)
    await load()
    expect(lookups(project.id)).toBe(1)

    projectMeta.mockResolvedValueOnce(meta)
    vi.setSystemTime(Date.now() + 2 * 60_000)
    await load()
    await vi.waitFor(() => expect(requireProject(project.id).framework).toBe('laravel'))
    expect(lookups(project.id)).toBe(2)
  })

  it('drops the result of a project deleted meanwhile', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()
    await open(project.id)
    deleteProjectCascade(project.id, [])
    await vi.waitFor(() => expect(topics).toContain(`project:${project.id}`))
    topics = []

    lookup.resolve()
    await new Promise(resolve => setTimeout(resolve, 150))

    expect(getProject(project.id)).toBeUndefined()
    expect(topics).not.toContain(`project:${project.id}`)
  })

  it('drops the result of a branch that is no longer the default', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()
    await load()
    updateProjectConfig(project.id, { defaultBranch: 'develop' })

    lookup.resolve()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(requireProject(project.id).framework).toBeNull()
  })

  it.each([
    { from: 'the project list', ask: () => load() },
    { from: 'the project page', ask: (p: Project) => openSecurity(p.id) },
    { from: 'the periodic sweep', ask: () => replanStale() },
    { from: 'a push', ask: (p: Project) => onDefaultBranchPush(p) },
    { from: 'changed settings', ask: (p: Project) => onSecurityChecksChanged(p) },
  ])('plans security from $from as soon as the stack that decides the checks is known', async ({ ask }) => {
    const project = unknownProject()
    const lookup = pendingLookup()
    await ask(project)
    await load()
    expect(lookups(project.id)).toBe(1)
    expect(fileShas).not.toHaveBeenCalled()

    lookup.resolve()
    await vi.waitFor(() => expect(fileShas).toHaveBeenCalled())
    expect(fileShas.mock.calls[0]![0]).toMatchObject({ id: project.id, framework: 'laravel' })
  })

  it('says that security could not be checked when the stack lookup fails', async () => {
    const project = unknownProject()
    const lookup = pendingLookup()
    expect((await openSecurity(project.id)).json).toMatchObject({ planning: true, error: null })

    lookup.reject()
    await vi.waitFor(async () => expect((await openSecurity(project.id)).json).toMatchObject({ planning: false, error: 'GitHub is down' }))
  })
})
