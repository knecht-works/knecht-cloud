import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { ideHostDir, stagedIdeCommit } from '#server/daemon/ide'
import { cookieValue } from '#server/utils/cookies'

// The browser cache is per origin and every session's IDE has its own, so its two big scripts load
// from the dashboard's. Scripts only: the stylesheet would need the SVGs it links on that origin too.
const SHARED_SCRIPTS = ['/out/nls.messages.js', '/out/vs/code/browser/workbench/workbench.js']

const OWN_SCRIPTS_COOKIE = 'ide-own-scripts'

// The dashboard can be out of reach for these requests, e.g. behind a proxy with its own login.
const FALLBACK = `addEventListener('error',e=>{if(e.target.matches?.('script[data-shared]')){document.cookie='${OWN_SCRIPTS_COOKIE}=1;path=/;max-age=86400';if(document.cookie.includes('${OWN_SCRIPTS_COOKIE}='))location.reload()}},true)`
const FALLBACK_HASH = `'sha256-${createHash('sha256').update(FALLBACK).digest('base64')}'`

const staticPath = (commit: string): string => `/stable-${commit}/static`

// Any module, not only the two: workbench.js imports some by path (the keyboard layouts), so from the origin it came from.
const IDE_MODULE = /^\/out(?:\/[\w-][\w.-]*)+\.js$/

export function sharedIdeScript(path: string): string | null {
  const commit = stagedIdeCommit()
  if (!commit || !path.startsWith(staticPath(commit))) return null
  const module = path.slice(staticPath(commit).length)
  return IDE_MODULE.test(module) ? join(ideHostDir(), module) : null
}

interface IdePage {
  html: string
  csp: string
}

// Anything but the page of the staged IDE version is left as it is.
export function shareIdeScripts(page: IdePage, dashboardHost: string, cookies: string | undefined): IdePage {
  const commit = stagedIdeCommit()
  if (!commit || !/^[a-z0-9.-]+(?::\d+)?$/i.test(dashboardHost) || cookieValue(cookies ?? '', OWN_SCRIPTS_COOKIE)) return page
  const tags = SHARED_SCRIPTS.map(s => `<script type="module" src="${staticPath(commit)}${s}"></script>`)
  const policy = 'script-src \'self\' '
  const occursOnce = (text: string, part: string): boolean => text.split(part).length === 2
  if (!occursOnce(page.csp, policy) || !['<head>', ...tags].every(part => occursOnce(page.html, part))) return page

  // No scheme: both then follow the page's own, whatever proxies sit in front.
  const html = tags.reduce((text, tag) => text.replace(tag, tag.replace('src="', `data-shared src="//${dashboardHost}`)), page.html)
  return {
    html: html.replace('<head>', `<head><script>${FALLBACK}</script>`),
    csp: page.csp.replace(policy, `${policy}${dashboardHost}${staticPath(commit)}/out/ ${FALLBACK_HASH} `),
  }
}
