import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'

vi.mock('#server/utils/github-app', () => ({}))
vi.mock('#server/utils/framework', () => ({ backfillFrameworks: async () => {} }))

const list = (await import('#server/api/projects/index.get')).default
const show = (await import('#server/api/projects/[id].get')).default
const favicon = (await import('#server/api/projects/[id]/favicon.get')).default
const { setProjectMeta } = await import('#server/stores/projects')

const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
const pngDataUrl = `data:image/png;base64,${png.toString('base64')}`

const getFavicon = (url: string) => callRoute(favicon, { method: 'GET', route: '/api/projects/:id/favicon', path: url })

async function listed(id: number) {
  const { json } = await callRoute(list, { method: 'GET' })
  return (json as Array<Record<string, unknown>>).find(p => p.id === id)!
}

describe('project favicons', () => {
  it('lists a favicon URL instead of the icon and leaves out env vars', async () => {
    const project = makeProject({ favicon: pngDataUrl, envVars: [{ key: 'SECRET', value: 'x' }] })
    const item = await listed(project.id)
    expect(item.favicon).toMatch(new RegExp(`^/api/projects/${project.id}/favicon\\?v=[0-9a-f]{12}$`))
    expect(item).not.toHaveProperty('envVars')

    const { json } = await callRoute(show, { method: 'GET', route: '/:id', path: `/${project.id}` })
    expect((json as { favicon: string }).favicon).toBe(item.favicon)
  })

  it('serves the stored icon as an image that cannot run script', async () => {
    const project = makeProject({ favicon: pngDataUrl })
    const res = await getFavicon((await listed(project.id)).favicon as string)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
    expect(res.headers.get('cache-control')).toContain('immutable')
  })

  it('decodes a percent-encoded SVG data URL', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    const project = makeProject({ favicon: `data:image/svg+xml,${encodeURIComponent(svg)}` })
    const res = await getFavicon(`/api/projects/${project.id}/favicon`)
    expect(res.headers.get('content-type')).toBe('image/svg+xml')
    expect(res.text).toBe(svg)
  })

  it('gives a new URL when the icon changes', async () => {
    const project = makeProject({ favicon: pngDataUrl })
    const before = (await listed(project.id)).favicon
    setProjectMeta(project.id, { favicon: `data:image/png;base64,${Buffer.from('other').toString('base64')}` })
    expect((await listed(project.id)).favicon).not.toBe(before)
  })

  it('has no favicon URL or route for a project without an icon', async () => {
    const project = makeProject({ favicon: '' })
    expect((await listed(project.id)).favicon).toBeNull()
    expect((await getFavicon(`/api/projects/${project.id}/favicon`)).status).toBe(404)
  })
})
