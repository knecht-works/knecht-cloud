import { setTimeout as sleep } from 'node:timers/promises'
import { AGENT_BROWSER_OUTPUT_DIR, BROWSER_SCRIPT_COMMAND, browserOptions } from '#server/utils/agent-browser'
import { sessionPreviewUrl } from '#server/utils/preview-target'
import { readSandboxAsset } from '#server/utils/sandbox-assets'
import type { ActionRuntime } from '#server/workflows/actions/types'
import { requireSession } from '#server/stores/sessions'
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'
import { parsePreviewHost } from '#shared/utils/preview-host'

const LOOKS = 3
const RETRY_MS = 3_000

export const START_PAGE_SCREENSHOT = `${AGENT_BROWSER_OUTPUT_DIR}/start-page.png`
export const START_PAGE_HTML = `${AGENT_BROWSER_OUTPUT_DIR}/start-page.html`

export interface PageFacts {
  // Why the browser could not open the page. Nothing else is set then.
  error?: string
  status: number | null
  url: string
  title: string
  images: { total: number, broken: number }
  // Stylesheets and scripts that did not load.
  assets: { url: string, reason: string }[]
  scriptErrors: string[]
  // What the page requested from addresses that only answer inside the container.
  containerOnly: string[]
  // A few pages the start page links to.
  links: { url: string, status: number | null }[]
  // Why the page does not use the dev server.
  devServer?: string
}

// Null when no browser could look, which says nothing about the page.
export async function lookAtStartPage(rt: ActionRuntime): Promise<PageFacts | null> {
  const url = sessionPreviewUrl(requireSession(rt.sessionId))
  if (!url) throw new Error(`The project has no page to show: it needs a dev server and its port in ${REPO_CONFIG_FILE}.`)
  rt.log('\n▶ Looking at the start page in a browser\n')
  try {
    const script = (await readSandboxAsset('browser/look-at-page.cjs')).toString('utf8')
    const look = async () => JSON.parse(await rt.sandbox.exec(BROWSER_SCRIPT_COMMAND, {
      input: script,
      env: { KNECHT_LOOK: JSON.stringify({ url, screenshot: START_PAGE_SCREENSHOT, html: START_PAGE_HTML, ...browserOptions(rt.sessionId) }) },
    })) as PageFacts
    let facts = await look()
    // A dev server that still bundles answers its first requests with errors and reloads the page.
    for (let i = 1; i < LOOKS && (pageProblem(facts) || failedLinks(facts).length); i++) {
      await sleep(RETRY_MS, undefined, { signal: rt.signal })
      facts = await look()
    }
    return facts
  }
  catch (e) {
    rt.signal.throwIfAborted()
    rt.log(`\nNo browser could look at the start page: ${(e as Error).message}\n`)
    return null
  }
}

// Only what is wrong on any site. Whether the page is the right one is for the agent to see.
export function pageProblem(facts: PageFacts): string | null {
  if (facts.error) return `The start page does not load in a browser: ${facts.error}`
  if (facts.status !== null && facts.status >= 500) return `The start page returns HTTP ${facts.status}.`
  const own = facts.assets.filter(asset => isOwnAddress(asset.url, facts.url))
  if (own.length) {
    const more = own.length > 3 ? ` and ${own.length - 3} more` : ''
    return `The start page loads without its own styles or scripts: ${own.slice(0, 3).map(a => `${a.url} (${a.reason})`).join(', ')}${more}.`
  }
  return null
}

const failedLinks = (facts: PageFacts) => facts.links.filter(link => link.status !== null && link.status >= 500)

// What the screenshot does not show. Whether it matters is for the agent to decide.
export function pageWarnings(facts: PageFacts): string[] {
  const warnings = []
  if (facts.containerOnly.length) {
    warnings.push(`Warning: the page loads ${facts.containerOnly.join(', ')}. This address only works inside the container: your browser shows it, the one of the user probably does not. Build such URLs from KNECHT_PREVIEW_URL.`)
  }
  const failed = failedLinks(facts)
  if (failed.length) warnings.push(`Warning: linked pages fail: ${failed.map(l => `${new URL(l.url).pathname} (HTTP ${l.status})`).join(', ')}.`)
  return warnings
}

// The dev server and further hosts of the project have addresses of their own in the session.
// One that only works inside the container is the site's own as well, written into the page by mistake.
function isOwnAddress(asset: string, page: string): boolean {
  const { host, hostname } = new URL(asset)
  const session = parsePreviewHost(host)?.sessionId
  if (session !== undefined && session === parsePreviewHost(new URL(page).host)?.sessionId) return true
  return host === new URL(page).host || ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(hostname) || hostname.endsWith('.ddev.site')
}
