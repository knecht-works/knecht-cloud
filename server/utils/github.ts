import type { Octokit } from 'octokit'
import { ENV_DETECT_FILES, type ReadFile } from '#server/utils/env-detect'
import { VITE_CONFIG_FILES } from '#server/utils/boot-commands'
import { ENV_EXAMPLE_FILES } from '#server/utils/env-example'

// A file over 1 MB comes back without inline content and reads as '': it
// exists, which is all a lockfile has to say.
async function readRepoFile(
  octokit: Octokit,
  owner: string,
  repo: string,
  path: string,
  ref?: string,
): Promise<string | null> {
  const { data } = await octokit.rest.repos.getContent({ owner, repo, path, ref })
  if (Array.isArray(data) || data.type !== 'file') return null
  if (!('content' in data) || !data.content) return ''
  return Buffer.from(data.content, 'base64').toString('utf8')
}

export async function readRepoDir(
  octokit: Octokit,
  owner: string,
  repo: string,
  dir: string,
  ref?: string,
): Promise<Record<string, string>> {
  let entries: unknown
  try {
    entries = (await octokit.rest.repos.getContent({ owner, repo, path: dir, ref })).data
  }
  catch (e) {
    if ((e as { status?: number }).status === 404) return {}
    throw e
  }
  if (!Array.isArray(entries)) return {}
  const files = (entries as { type: string, name: string, path: string }[]).filter(e => e.type === 'file')
  return Object.fromEntries(await Promise.all(files.map(async f => [f.name, await readRepoFile(octokit, owner, repo, f.path, ref) ?? ''])))
}

async function rootNames(octokit: Octokit, owner: string, repo: string, ref?: string): Promise<Set<string>> {
  try {
    const { data } = await octokit.rest.repos.getContent({ owner, repo, path: '', ref })
    return new Set(Array.isArray(data) ? data.map(entry => entry.name) : [])
  }
  catch (e) {
    if ((e as { status?: number }).status === 404) return new Set()
    throw e
  }
}

export async function repoReader(
  octokit: Octokit,
  owner: string,
  repo: string,
  ref?: string,
): Promise<ReadFile> {
  const load = async (path: string): Promise<[string, string | null]> => {
    try {
      return [path, await readRepoFile(octokit, owner, repo, path, ref)]
    }
    catch (e) {
      if ((e as { status?: number }).status === 404) return [path, null]
      throw e
    }
  }
  // All repositories share 10 request slots, so the root listing says which of its files are worth a request.
  const [root, ...nested] = await Promise.all([
    rootNames(octokit, owner, repo, ref),
    ...ENV_DETECT_FILES.filter(path => path.includes('/')).map(load),
  ])
  const files = new Map([...nested, ...await Promise.all([...ENV_DETECT_FILES, ...ENV_EXAMPLE_FILES, ...VITE_CONFIG_FILES].filter(path => root.has(path)).map(load))])
  return path => files.get(path) ?? null
}

export async function fetchFrameworkVersion(
  octokit: Octokit,
  owner: string,
  repo: string,
  pkg: string,
  ref?: string,
): Promise<string | null> {
  try {
    const content = await readRepoFile(octokit, owner, repo, 'composer.lock', ref)
    if (content === null) return null
    const lock = JSON.parse(content) as {
      packages?: { name: string, version: string }[]
    }
    const found = lock.packages?.find(p => p.name === pkg)
    if (!found) return null
    return found.version.replace(/^v/, '').match(/^\d+\.\d+(?:\.\d+)?/)?.[0] ?? null
  }
  catch {
    return null
  }
}
