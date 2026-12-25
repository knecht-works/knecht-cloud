import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { withServer, type Route } from '../helpers/http-server'
import { plane } from '#server/integrations/plane'
import { forgetPlaneCache } from '#server/integrations/plane/api'
import { planeConnection } from '#server/integrations/plane/credentials'
import type { Project } from '#server/db/schema'

const RATE_LIMIT = 60
const WORKSPACE = '/api/v1/workspaces/acme'
const ITEM = `${WORKSPACE}/projects/p-1/work-items/wi-1`

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

// A Plane project whose work items are listed newest first, as Plane does.
function planeProject(count: number, maxPerPage: number, parents: Record<number, string>) {
  const items = Array.from({ length: count }, (_, i) => {
    const n = count - i
    return { id: `wi-${n}`, sequence_id: n, name: `Item ${n}`, parent: parents[n] ?? null, description_html: '<p>text</p>' }
  })
  let requests = 0
  const limited = (route: Route): Route => (req, res, body) => ++requests > RATE_LIMIT ? send(res, 429, { error: 'rate' }) : route(req, res, body)
  const page = (rows: unknown[]) => ({ results: rows, next_page_results: false })
  const current = { ...items.at(-1), parent: 'wi-2' }
  const routes: Record<string, Route> = {
    [`GET ${WORKSPACE}/projects/`]: (_req, res) => send(res, 200, page([{ id: 'p-1', identifier: 'PROJ', name: 'Project' }])),
    [`GET ${WORKSPACE}/projects/p-1/project-members/`]: (_req, res) => send(res, 200, []),
    [`GET ${WORKSPACE}/work-items/PROJ-1/`]: (_req, res) => send(res, 200, current),
    [`GET ${ITEM}/`]: (_req, res) => send(res, 200, { ...current, parent: { id: 'wi-2' } }),
    [`GET ${ITEM}/comments/`]: (_req, res) => send(res, 200, page([])),
    [`GET ${ITEM}/links/`]: (_req, res) => send(res, 200, page([])),
    [`GET ${ITEM}/attachments/`]: (_req, res) => send(res, 200, []),
    [`GET ${ITEM}/relations/`]: (_req, res) => send(res, 200, { blocking: ['wi-3'], blocked_by: ['wi-elsewhere'], relates_to: ['wi-4'] }),
    [`GET ${WORKSPACE}/projects/p-1/work-items/`]: (req, res) => {
      const query = new URL(req.url!, 'http://plane').searchParams
      const perPage = Number(query.get('per_page'))
      if (perPage > maxPerPage) return send(res, 400, { detail: `Invalid per_page value. Cannot exceed ${maxPerPage}.` })
      const offset = Number(query.get('cursor')?.split(':')[1] ?? 0)
      const fields = query.get('fields')?.split(',')
      const rows = items.slice(offset * perPage, (offset + 1) * perPage)
      send(res, 200, {
        results: fields ? rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key)))) : rows,
        next_cursor: `${perPage}:${offset + 1}:0`,
        next_page_results: (offset + 1) * perPage < count,
      })
    },
  }
  return Object.fromEntries(Object.entries(routes).map(([key, route]) => [key, limited(route)]))
}

async function ticketLinks(routes: Record<string, Route>): Promise<string[]> {
  let links: string[] = []
  await withServer(routes, async (origin) => {
    planeConnection.save({ siteUrl: origin, workspaceSlug: 'acme', apiKey: 'k' }, { accountId: 'u-knecht' })
    const ticket = await plane.objects.context({} as Project, { integration: 'plane', kind: 'issue', key: 'PROJ-1' })
    links = ticket.links.map(l => `${l.key} (${l.relation}): ${l.title}`)
  })
  return links
}

describe('linked work items of a Plane ticket', () => {
  afterEach(() => {
    planeConnection.remove()
    forgetPlaneCache()
  })

  it('names parent, sub-items and relations in a project too large for small pages within the rate limit', async () => {
    expect(await ticketLinks(planeProject(7000, 1000, { 5: 'wi-1', 3500: 'wi-1', 6999: 'wi-1', 7000: 'wi-2' }))).toEqual([
      'PROJ-2 (parent): Item 2',
      'PROJ-6999 (sub-work item): Item 6999',
      'PROJ-3500 (sub-work item): Item 3500',
      'PROJ-5 (sub-work item): Item 5',
      'PROJ-3 (blocking): Item 3',
      'PROJ-4 (relates to): Item 4',
    ])
  })

  it('still names all of them when Plane refuses pages over 100', async () => {
    expect(await ticketLinks(planeProject(250, 100, { 5: 'wi-1', 240: 'wi-1' }))).toEqual([
      'PROJ-2 (parent): Item 2',
      'PROJ-240 (sub-work item): Item 240',
      'PROJ-5 (sub-work item): Item 5',
      'PROJ-3 (blocking): Item 3',
      'PROJ-4 (relates to): Item 4',
    ])
  })
})
