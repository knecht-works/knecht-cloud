import { describe, expect, it } from 'vitest'
import { makeProject } from '../helpers/db'
import { withMcpServer } from '../helpers/mcp-server'

const { deleteMcpServer, effectiveMcpServers, insertMcpServer, mcpServersOffIn, setMcpServerOffIn } = await import('#server/stores/mcp-servers')
const { mcpHeaders, prepareMcp } = await import('#server/utils/mcp')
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
})
