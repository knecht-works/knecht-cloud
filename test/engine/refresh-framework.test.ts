import { describe, expect, it, vi } from 'vitest'
import { makeProject } from '../helpers/db'

const projectMeta = vi.fn()
vi.mock('#server/git', () => ({ gitProvider: () => ({ projectMeta }) }))

const { refreshFramework } = await import('#server/utils/framework')
const { requireProject } = await import('#server/stores/projects')

describe('refreshFramework', () => {
  it('stores the framework version found on the default branch', async () => {
    const project = makeProject({ framework: 'craftcms', frameworkVersion: '4.9', favicon: 'icon' })
    projectMeta.mockResolvedValueOnce({ framework: 'craftcms', frameworkVersion: '5.4', ddevEnv: {} })

    await refreshFramework(project)

    expect(projectMeta).toHaveBeenLastCalledWith(project, 'main')
    expect(requireProject(project.id)).toMatchObject({ framework: 'craftcms', frameworkVersion: '5.4', favicon: 'icon' })
  })

  it('stores the stack found on the default branch, not only the one found when the project was added', async () => {
    const stack = (nodeVersion: string) => ({ webserver: null, phpVersion: '8.2', dbType: 'mariadb', dbVersion: '10.11', nodeVersion, packageManager: null, detected: null })
    const project = makeProject({ framework: 'craftcms', frameworkVersion: '5.4', ddevEnv: stack('18') })
    projectMeta.mockResolvedValueOnce({ framework: 'craftcms', frameworkVersion: '5.4', ddevEnv: stack('22') })

    await refreshFramework(project)

    expect(requireProject(project.id).ddevEnv).toEqual(stack('22'))
  })
})
