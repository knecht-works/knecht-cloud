import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The workers inherit TMPDIR, so everything a test leaves in os.tmpdir() goes with the run.
export default function setup() {
  const root = mkdtempSync(join(tmpdir(), 'knecht-vitest-'))
  process.env.TMPDIR = root
  return () => rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
