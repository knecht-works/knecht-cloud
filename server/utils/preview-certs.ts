import { previewLabel } from '#shared/utils/preview-host'
import { devServerLabel } from '#server/utils/dev-origin'
import { previewOrigin } from '#server/utils/origin'
import { getSessionRow } from '#server/stores/sessions'

const ISSUE_TIMEOUT_MS = 60_000

// Caddy issues a preview host's certificate on its first TLS handshake. Shaking hands
// while the stack boots keeps that issuance out of the first page load.
export function warmPreviewCertificates(sessionId: number): void {
  const session = getSessionRow(sessionId)
  for (const origin of previewCertOrigins(sessionId, session?.previewHosts ?? [], session?.previewPort != null)) {
    fetch(origin, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(ISSUE_TIMEOUT_MS) }).catch(() => {})
  }
}

export function previewCertOrigins(sessionId: number, hosts: string[], devServer: boolean): string[] {
  const labels = [undefined, ...hosts.slice(1).map(previewLabel), ...(devServer ? [devServerLabel(sessionId)] : [])]
  return labels
    .map(label => previewOrigin(sessionId, label))
    .filter((origin): origin is string => !!origin?.startsWith('https:'))
}
