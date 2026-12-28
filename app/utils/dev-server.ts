import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'

export function parsePort(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null
}

export function devServerError(command: string, portText: string): string | undefined {
  const port = parsePort(portText)
  if (command.trim() && port === null) return 'Add the port the dev server listens on'
  if (port !== null && (port < 1 || port > 65535)) return 'The port must be between 1 and 65535'
  if (port === PREVIEW_FORWARD_PORT) return `Port ${PREVIEW_FORWARD_PORT} is reserved for the preview`
  return undefined
}
