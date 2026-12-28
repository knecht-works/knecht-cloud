import { AGENT_IMAGE_DIR, AGENT_IMAGE_FILE } from '#shared/utils/agent-images'
import { readConfined } from '#server/utils/confined-fs'
import { sessionCheckoutDir } from '#server/utils/storage'

const MAX_BYTES = 10 * 1024 * 1024

export function readAgentImage(sessionId: number, file: string): Buffer | null {
  if (!AGENT_IMAGE_FILE.test(file)) return null
  try {
    return readConfined(sessionCheckoutDir(sessionId), `${AGENT_IMAGE_DIR}/${file}`, MAX_BYTES)
  }
  catch {
    return null
  }
}
