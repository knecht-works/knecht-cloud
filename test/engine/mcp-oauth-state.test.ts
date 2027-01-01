import { beforeEach, describe, expect, it } from 'vitest'
import { makeProject } from '../helpers/db'
import { withOAuthMcpServer } from '../helpers/mcp-server'

const { getMcpServer, insertMcpServer } = await import('#server/stores/mcp-servers')
const { encryptOAuthState, finishMcpOAuth, mcpAccessToken, readOAuthState, startMcpOAuth } = await import('#server/utils/mcp-oauth')
const { decrypt, encrypt } = await import('#server/utils/crypto')
const { db, schema } = await import('#server/db')

const REDIRECT = 'https://knecht.example/auth/mcp/callback'

beforeEach(() => {
  db.delete(schema.mcpServers).run()
})

const stored = (json: string) => ({ oauthEnc: encrypt(json) })
const plain = (row: { oauthEnc: string | null }) => JSON.parse(decrypt(row.oauthEnc!)) as Record<string, unknown>

describe('the stored sign-in of an MCP server', () => {
  it('is read whole while a sign-in runs and after it, as the server and the SDK wrote it', async () => {
    await withOAuthMcpServer(async (server) => {
      const row = insertMcpServer({ projectId: makeProject().id, name: 'docs', url: server.url, auth: 'oauth' })

      await startMcpOAuth(row, REDIRECT, 'flow-state')
      const started = getMcpServer(row.id)!
      expect(readOAuthState(started)).toEqual(plain(started))
      expect(readOAuthState(started).pending).toMatchObject({
        redirectUrl: REDIRECT,
        verifier: expect.any(String),
        client: { client_id: 'client-1', redirect_uris: [REDIRECT] },
        discovery: { authorizationServerUrl: expect.any(String) },
      })

      await finishMcpOAuth(started, 'the-code', 'sam')
      const finished = getMcpServer(row.id)!
      expect(readOAuthState(finished)).toEqual(plain(finished))
      expect(readOAuthState(finished)).toMatchObject({
        tokens: { access_token: 'at-1', token_type: expect.any(String) },
        expiresAt: expect.any(Number),
        client: { client_id: 'client-1' },
      })

      await startMcpOAuth(finished, REDIRECT, 'again')
      const reconnecting = getMcpServer(row.id)!
      expect(readOAuthState(reconnecting)).toEqual(plain(reconnecting))
      expect(readOAuthState(reconnecting).tokens?.access_token).toBe('at-1')
      expect(readOAuthState(reconnecting).pending?.tokens).toBeUndefined()
    })
  })

  it('is read whole for a client entered by hand', () => {
    const state = { client: { client_id: 'knecht', client_secret: 'client-s3cret' }, manualClient: true }

    expect(readOAuthState({ oauthEnc: encryptOAuthState(state) })).toEqual(state)
    expect(readOAuthState(stored('{"client":{"client_id":"knecht"},"manualClient":true}'))).toEqual({ client: { client_id: 'knecht' }, manualClient: true })
  })

  it('keeps fields Knecht does not know, at every depth', () => {
    const state = {
      version: 2,
      redirectUrl: REDIRECT,
      client: { client_id: 'c', client_id_issued_at: 1, redirect_uris: [REDIRECT], software_id: null, vendor: { tier: 'free' } },
      manualClient: false,
      tokens: { access_token: 'at', refresh_token: 'rt', token_type: 'Bearer', expires_in: 3600, scope: 'read', id_token: 'id', vendor_team: { id: 7 } },
      expiresAt: 1_767_225_600_000,
      verifier: 'v',
      discovery: { authorizationServerUrl: 'https://as.example', resourceMetadata: { resource: 'https://mcp.example/mcp', vendor: [1] }, authorizationServerMetadata: null },
      pending: { redirectUrl: REDIRECT, verifier: 'v2', future: { nested: true }, pending: { verifier: 'v3' } },
    }

    expect(readOAuthState(stored(JSON.stringify(state)))).toEqual(state)
  })

  it('is read with tokens that carry an access token alone', () => {
    expect(readOAuthState(stored('{"tokens":{"access_token":"at"}}'))).toEqual({ tokens: { access_token: 'at' } })
  })

  it('is read without an expiry when the server named a lifetime no date can hold', async () => {
    await withOAuthMcpServer(async (server) => {
      server.expiresIn = 1e306
      const row = insertMcpServer({ projectId: makeProject().id, name: 'docs', url: server.url, auth: 'oauth' })
      await startMcpOAuth(row, REDIRECT, 'flow-state')
      await finishMcpOAuth(getMcpServer(row.id)!, 'the-code', 'sam')

      const finished = getMcpServer(row.id)!
      expect(plain(finished).expiresAt).toBeNull()
      expect(readOAuthState(finished)).toEqual(plain(finished))
      expect(await mcpAccessToken(finished)).toBe('at-1')
    })
  })

  it('is empty when there is none', () => {
    expect(readOAuthState({ oauthEnc: null })).toEqual({})
    expect(readOAuthState({ oauthEnc: '' })).toEqual({})
    expect(readOAuthState(stored('{}'))).toEqual({})
  })

  it('cannot be read when it is not JSON or not encrypted by Knecht', () => {
    expect(() => readOAuthState(stored('{"tokens":'))).toThrow()
    expect(() => readOAuthState(stored('not json'))).toThrow()
    expect(() => readOAuthState({ oauthEnc: 'garbage' })).toThrow()
  })

  const WRONG: [string, string][] = [
    ['null', 'null'],
    ['a string', '"state"'],
    ['a number', '7'],
    ['a list', '[{"tokens":{"access_token":"at"}}]'],
    ['tokens that are text', '{"tokens":"at"}'],
    ['tokens without an access token', '{"tokens":{"refresh_token":"rt"}}'],
    ['an access token that is no text', '{"tokens":{"access_token":5}}'],
    ['an expiry that is text', '{"tokens":{"access_token":"at"},"expiresAt":"soon"}'],
    ['a client that is text', '{"client":"knecht"}'],
    ['a client with redirects that are text', '{"client":{"client_id":"c","redirect_uris":"https://knecht.example"}}'],
    ['a client with redirects that are no text', '{"client":{"client_id":"c","redirect_uris":[1]}}'],
    ['a refresh token that is no text', '{"tokens":{"access_token":"at","refresh_token":5}}'],
    ['a manual client flag that is text', '{"manualClient":"true"}'],
    ['a discovery that is text', '{"discovery":"https://as.example"}'],
    ['tokens that are null', '{"tokens":null}'],
    ['a client that is null', '{"client":null}'],
    ['a pending sign-in that is null', '{"pending":null}'],
    ['a verifier that is no text', '{"verifier":5}'],
    ['a redirect that is no text', '{"redirectUrl":["https://knecht.example"]}'],
    ['a pending sign-in that is text', '{"pending":"yes"}'],
    ['a pending sign-in with broken tokens', '{"pending":{"tokens":"at"}}'],
  ]
  it.each(WRONG)('cannot be read when it is JSON of another shape: %s', (_name, json) => {
    expect(() => readOAuthState(stored(json))).toThrow()
  })
})
