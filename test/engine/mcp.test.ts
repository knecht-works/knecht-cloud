import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeProject } from '../helpers/db'
import { withMcpServer } from '../helpers/mcp-server'

const { deleteMcpServer, effectiveMcpServers, insertMcpServer, mcpServersOffIn, setMcpServerOffIn, updateMcpServer } = await import('#server/stores/mcp-servers')
const { checkMcpServer, mcpHeaders, prepareMcp } = await import('#server/utils/mcp')
const { encrypt } = await import('#server/utils/crypto')
const { db, schema } = await import('#server/db')

function clearMcp() {
  db.delete(schema.mcpServers).run()
}

describe('effectiveMcpServers', () => {
  it('combines global and project servers, a project server replacing the global one of its name', () => {
    clearMcp()
    const project = makeProject()
    const other = makeProject()
    insertMcpServer({ projectId: null, name: 'docs', url: 'https://global.example/mcp' })
    insertMcpServer({ projectId: null, name: 'errors', url: 'https://global-errors.example/mcp' })
    insertMcpServer({ projectId: project.id, name: 'docs', url: 'https://project.example/mcp' })
    insertMcpServer({ projectId: other.id, name: 'other', url: 'https://other.example/mcp' })

    expect(effectiveMcpServers(project.id).map(s => [s.name, s.url])).toEqual([
      ['docs', 'https://project.example/mcp'],
      ['errors', 'https://global-errors.example/mcp'],
    ])
  })
})

describe('switching a global server off in a project', () => {
  it('forgets the switch when the server is deleted', () => {
    clearMcp()
    const project = makeProject()
    const docs = insertMcpServer({ projectId: null, name: 'docs', url: 'https://global.example/mcp' })
    setMcpServerOffIn(project.id, docs.id, true)
    deleteMcpServer(docs.id)
    expect(mcpServersOffIn(project.id)).toEqual([])
  })
})

describe('mcpHeaders', () => {
  it('sends a catalog token with the entry\'s own prefix', async () => {
    const row = insertMcpServer({ projectId: makeProject().id, name: 'sentry', catalogId: 'sentry', auth: 'token', secretsEnc: { token: encrypt('sntryu_abc') } })
    expect(await mcpHeaders(row)).toEqual([{ name: 'Authorization', value: 'Sentry-Bearer sntryu_abc', secret: true }])
  })
})

describe('prepareMcp', () => {
  it('references secret headers through env and keeps plain headers inline', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer('Bearer s3cret', async (server) => {
      insertMcpServer({
        projectId: project.id,
        name: 'my-docs',
        url: server.url,
        headers: [{ name: 'Authorization', value: null }, { name: 'X-Team', value: 'web' }],
        secretsEnc: { Authorization: encrypt('Bearer s3cret') },
      })

      const setup = await prepareMcp(project.id)

      expect(setup.notices).toEqual([])
      expect(setup.servers).toEqual({
        'my-docs': {
          type: 'remote',
          url: server.url,
          headers: { 'Authorization': '{env:KNECHT_MCP_MY_DOCS_0}', 'X-Team': 'web' },
          oauth: false,
          enabled: true,
        },
      })
      expect(setup.env).toEqual({ KNECHT_MCP_MY_DOCS_0: 'Bearer s3cret' })
      expect(server.authorizations).toContain('Bearer s3cret')
    })
  })

  it('refuses a header value that would break the generated config', async () => {
    clearMcp()
    const project = makeProject()
    insertMcpServer({ projectId: project.id, name: 'docs', url: 'https://docs.example/mcp', headers: [{ name: 'X-Key', value: null }], secretsEnc: { 'X-Key': encrypt('a"b') } })

    const setup = await prepareMcp(project.id)

    expect(setup.servers).toEqual({})
    expect(setup.notices).toEqual([expect.stringContaining('quote')])
  })

  it('lists unavailable servers by name, not in the order they fail', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer('Bearer key', slow => withMcpServer('Bearer key', async (fast) => {
      slow.delayMs = 100
      insertMcpServer({ projectId: project.id, name: 'a-slow', url: slow.url })
      insertMcpServer({ projectId: project.id, name: 'b-fast', url: fast.url })

      const { notices } = await prepareMcp(project.id)

      expect(notices).toEqual([expect.stringContaining('"a-slow"'), expect.stringContaining('"b-fast"')])
    }))
  })
})

describe('a server that changes between turns', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const names = async (projectId: number) => Object.keys((await prepareMcp(projectId)).servers)

  it('waits once for a server that never answers, not on every turn', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer(null, async (server) => {
      server.state = 'hanging'
      insertMcpServer({ projectId: project.id, name: 'docs', url: server.url })

      const first = performance.now()
      expect((await prepareMcp(project.id)).notices).toEqual([expect.stringContaining('no answer within 8s')])
      expect(performance.now() - first).toBeLessThan(12_000)

      const second = performance.now()
      const setup = await prepareMcp(project.id)
      expect(performance.now() - second).toBeLessThan(1_000)
      expect(setup.servers).toEqual({})
      expect(setup.notices).toEqual([expect.stringMatching(/"docs" is unavailable.*no answer within 8s.*next turn/)])
    })
  })

  it('drops a server that died and takes it back once it answers again', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer(null, async (server) => {
      insertMcpServer({ projectId: project.id, name: 'docs', url: server.url })
      expect(await names(project.id)).toEqual(['docs'])
      server.state = 'down'
      await vi.waitFor(async () => expect(await names(project.id)).toEqual([]))
      server.state = 'up'
      await vi.waitFor(async () => expect(await names(project.id)).toEqual(['docs']))
    })
  })

  it('takes a repaired server back on the next turn after a connection test or a saved change', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer('Bearer right', async (server) => {
      const headers = [{ name: 'Authorization', value: null }]
      const row = insertMcpServer({ projectId: project.id, name: 'docs', url: server.url, headers, secretsEnc: { Authorization: encrypt('Bearer wrong') } })
      expect(await names(project.id)).toEqual([])

      const fixed = updateMcpServer(row.id, { secretsEnc: { Authorization: encrypt('Bearer right') } })!
      expect(await names(project.id)).toEqual(['docs'])

      server.state = 'down'
      await expect(checkMcpServer(fixed, server.url, await mcpHeaders(fixed))).rejects.toThrow()
      expect(await names(project.id)).toEqual([])
      server.state = 'up'
      await checkMcpServer(fixed, server.url, await mcpHeaders(fixed))
      expect(await names(project.id)).toEqual(['docs'])
    })
  })

  it('does not trust an old answer after a pause', async () => {
    clearMcp()
    const project = makeProject()
    await withMcpServer(null, async (server) => {
      server.state = 'down'
      insertMcpServer({ projectId: project.id, name: 'docs', url: server.url })
      expect(await names(project.id)).toEqual([])
      server.state = 'up'
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 })
      expect(await names(project.id)).toEqual(['docs'])
    })
  })
})
