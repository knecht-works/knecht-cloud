import { createHmac, timingSafeEqual } from 'node:crypto'
import { deriveKey } from '#server/utils/crypto'

function bridgeKey(): Buffer {
  return deriveKey('knecht-agent-bridge', 'hmac-token')
}

export function bridgeToken(sessionId: number): string {
  // The `run-` prefix must stay: tokens baked into older checkouts' credential
  // helper config were derived with it.
  return createHmac('sha256', bridgeKey()).update(`run-${sessionId}`).digest('hex')
}

export function verifyBridgeToken(sessionId: number, provided: string): boolean {
  const expected = Buffer.from(bridgeToken(sessionId))
  const given = Buffer.from(provided)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

// Set up per session by attachBridgeHost in sandbox.ts.
export const BRIDGE_HOST = 'knecht-bridge'

export function bridgeBaseUrl(): string {
  return `http://${BRIDGE_HOST}:${process.env.NITRO_PORT || process.env.PORT || '3000'}`
}

// Runs in the container of the session, like every program on its checkout.
export function bridgeCredentialHelper(sessionId: number): string[] {
  const env = `KNECHT_BRIDGE_URL=${bridgeBaseUrl()}/agent-bridge KNECHT_BRIDGE_TOKEN=${bridgeToken(sessionId)} KNECHT_RUN_ID=${sessionId}`
  return ['git', 'config', 'credential.helper', `!${env} knecht-git credential`]
}
