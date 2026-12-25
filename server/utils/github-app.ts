import { createError } from 'h3'
import { App, Octokit } from 'octokit'
import { githubAppCredentials } from '#server/utils/github-credentials'
import { ofetch } from 'ofetch'

// GitHub ends a request itself after 10 s, so this much silence means that no answer is coming.
const SILENCE_MS = 15_000

// Octokit has no timeout, and a request without an answer holds one of the 10 places all repositories share.
async function fetchUnlessSilent(url: string, init: RequestInit): Promise<Response> {
  const silence = new AbortController()
  const timer = setTimeout(() => {
    const error = createError({ statusCode: 504, statusMessage: `GitHub sent nothing for ${SILENCE_MS / 1000} seconds` })
    // Octokit repeats a request that failed, a comment too, unless the error is an AbortError.
    silence.abort(Object.assign(error, { name: 'AbortError' }))
  }, SILENCE_MS)
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.any([silence.signal, ...init.signal ? [init.signal] : []]) })
    if (!response.body) return response
    // Read here, because Octokit takes a body that breaks off for a complete one.
    const chunks: Uint8Array[] = []
    for await (const chunk of response.body) {
      chunks.push(chunk)
      timer.refresh()
    }
    // Octokit's paging needs the url, which a new Response leaves empty.
    return Object.defineProperty(new Response(Buffer.concat(chunks), response), 'url', { value: response.url })
  }
  finally {
    clearTimeout(timer)
  }
}

let cachedApp: App | null = null
let cachedForAppId: string | null = null

function getApp(): App {
  const creds = githubAppCredentials()
  if (!creds) {
    throw new Error(
      'GitHub App not configured. Open the dashboard and complete the GitHub App setup.',
    )
  }
  if (cachedApp && cachedForAppId === creds.appId) return cachedApp
  cachedApp = new App({ appId: creds.appId, privateKey: creds.privateKey, Octokit: Octokit.defaults({ request: { fetch: fetchUnlessSilent } }) })
  cachedForAppId = creds.appId
  return cachedApp
}

const installationIds = new Map<string, number>()

async function getInstallationId(owner: string, repo: string): Promise<number> {
  const key = `${owner}/${repo}`
  const cached = installationIds.get(key)
  if (cached) return cached
  try {
    const { data } = await getApp().octokit.rest.apps.getRepoInstallation({ owner, repo })
    installationIds.set(key, data.id)
    return data.id
  }
  catch (e) {
    if ((e as { status?: number }).status === 404) {
      throw new Error(`GitHub App is not installed on ${key}. Install it on the repo and try again.`, { cause: e })
    }
    throw e
  }
}

export async function getInstallationClient(owner: string, repo: string): Promise<Octokit> {
  return getApp().getInstallationOctokit(await getInstallationId(owner, repo))
}

const tokenCache = new Map<string, { token: string, expiresAt: number }>()

export async function getInstallationToken(owner: string, repo: string): Promise<string> {
  const key = `${owner}/${repo}`
  const cached = tokenCache.get(key)
  if (cached && cached.expiresAt - Date.now() > 10 * 60_000) return cached.token

  const installationId = await getInstallationId(owner, repo)
  const { data } = await getApp().octokit.rest.apps.createInstallationAccessToken({
    installation_id: installationId,
    repositories: [repo],
  })
  tokenCache.set(key, { token: data.token, expiresAt: new Date(data.expires_at).getTime() })
  return data.token
}

// Octokit gives the whole process 10 request slots; the picker takes at most half, so runs and other pages keep going.
const PICKER_REQUESTS = 5
let pickerRequests = 0
const waitingForSlot: (() => void)[] = []

async function withPickerSlot<T>(request: () => Promise<T>): Promise<T> {
  if (pickerRequests < PICKER_REQUESTS) pickerRequests++
  else await new Promise<void>(resolve => waitingForSlot.push(resolve))
  try {
    return await request()
  }
  finally {
    const next = waitingForSlot.shift()
    if (next) next()
    else pickerRequests--
  }
}

export async function listAppRepositories() {
  const app = getApp()
  const installations = await app.octokit.paginate('GET /app/installations', { per_page: 100 })
  const active = installations.filter(i => !i.suspended_at)

  let failure: unknown
  const loadPage = (octokit: Octokit, page: number) => withPickerSlot(async () => {
    if (failure) throw failure
    try {
      return (await octokit.rest.apps.listReposAccessibleToInstallation({ per_page: 100, page })).data
    }
    catch (e) {
      failure ??= e
      throw e
    }
  })

  // With only suspended installations, asking anyway gets GitHub's reason instead of an empty list.
  const repos = await Promise.all((active.length ? active : installations).map(async ({ id }) => {
    const octokit = await app.getInstallationOctokit(id)
    const first = await loadPage(octokit, 1)
    const restCount = Math.max(0, Math.ceil(first.total_count / 100) - 1)
    const rest = await Promise.all(Array.from({ length: restCount }, (_, i) => loadPage(octokit, i + 2)))
    return [first, ...rest].flatMap(page => page.repositories)
  }))
  // A repository added or removed while the pages load can appear on two of them.
  return [...new Map(repos.flat().map(repo => [repo.id, repo])).values()]
}

export async function listRepoBranches(owner: string, repo: string): Promise<string[]> {
  const octokit = await getInstallationClient(owner, repo)
  const branches = await octokit.paginate(octokit.rest.repos.listBranches, {
    owner,
    repo,
    per_page: 100,
  })
  return branches.map(b => b.name)
}

export async function listRepoFolders(owner: string, repo: string, branch: string): Promise<string[]> {
  const octokit = await getInstallationClient(owner, repo)
  const { data: head } = await octokit.rest.repos.getBranch({ owner, repo, branch })
  let { data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: head.commit.sha, recursive: 'true' })
  if (data.truncated) {
    ;({ data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: head.commit.sha }))
  }
  return data.tree
    .filter(e => e.type === 'tree' && e.path && !/(^|\/)(node_modules|vendor)(\/|$)/.test(e.path))
    .map(e => e.path!)
    .sort((a, b) => a.localeCompare(b))
}

export interface RepoTreeEntry {
  path: string
  mode: string
  size: number
  sha: string
}

export type RepoTreeResult
  = | { status: 'unchanged', sha: string }
    | { status: 'missing-dir', sha: string }
    | { status: 'ok', sha: string, entries: RepoTreeEntry[] }

export async function readRepoTree(owner: string, repo: string, branch: string, dir = '', skipSha?: string): Promise<RepoTreeResult> {
  const octokit = await getInstallationClient(owner, repo)
  const { data: head } = await octokit.rest.repos.getBranch({ owner, repo, branch })
  if (skipSha && head.commit.sha === skipSha) return { status: 'unchanged', sha: head.commit.sha }
  let treeSha = head.commit.sha
  for (const segment of dir.split('/').filter(Boolean)) {
    const { data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: treeSha })
    const match = data.tree.find(e => e.type === 'tree' && e.path === segment && e.sha)
    if (!match?.sha) return { status: 'missing-dir', sha: head.commit.sha }
    treeSha = match.sha
  }
  const { data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: treeSha, recursive: 'true' })
  if (data.truncated) throw new Error(`${owner}/${repo} has too many files to read its tree`)
  const entries = data.tree
    .filter(e => e.type === 'blob' && e.path && e.sha && e.mode)
    .map(e => ({ path: e.path!, mode: e.mode!, size: e.size ?? 0, sha: e.sha! }))
  return { status: 'ok', sha: head.commit.sha, entries }
}

export async function readRepoBlob(owner: string, repo: string, sha: string): Promise<Buffer> {
  const octokit = await getInstallationClient(owner, repo)
  const { data } = await octokit.rest.git.getBlob({ owner, repo, file_sha: sha })
  return Buffer.from(data.content, data.encoding === 'base64' ? 'base64' : 'utf8')
}

// `<slug>[bot]` with the bot's noreply address is what makes GitHub link
// commits to the app's avatar and profile.
let cachedBotIdentity: { name: string, email: string } | null = null

export async function getBotIdentity(): Promise<{ name: string, email: string } | null> {
  if (cachedBotIdentity) return cachedBotIdentity
  try {
    const octokit = getApp().octokit
    const { data: app } = await octokit.rest.apps.getAuthenticated()
    if (!app?.slug) return null
    const login = `${app.slug}[bot]`
    // The app JWT may only call /app/* (users.getByUsername 403s), so the bot's
    // numeric id comes from the public users endpoint, unauthenticated.
    const user = await $fetch<{ id: number }>(`https://api.github.com/users/${encodeURIComponent(login)}`)
    cachedBotIdentity = { name: login, email: `${user.id}+${login}@users.noreply.github.com` }
    return cachedBotIdentity
  }
  catch (e) {
    console.warn(`Could not resolve the GitHub App bot identity (commits fall back to a generic one): ${(e as Error).message}`)
    return null
  }
}

export async function createIssueComment(owner: string, repo: string, issueNumber: number, body: string): Promise<{ url: string }> {
  const octokit = await getInstallationClient(owner, repo)
  const { data } = await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body })
  return { url: data.html_url }
}

export interface GithubIssueSnapshot {
  issue: Awaited<ReturnType<Octokit['rest']['issues']['get']>>['data']
  comments: Awaited<ReturnType<Octokit['rest']['issues']['listComments']>>['data']
  pull: Awaited<ReturnType<Octokit['rest']['pulls']['get']>>['data'] | null
  reviews: Awaited<ReturnType<Octokit['rest']['pulls']['listReviews']>>['data']
  reviewComments: Awaited<ReturnType<Octokit['rest']['pulls']['listReviewComments']>>['data']
  parent: { number: number, title: string } | null
  subIssues: { number: number, title: string }[]
}

// The full media type adds body_html, where GitHub signs the links of images in private repositories.
export async function getIssueSnapshot(owner: string, repo: string, issueNumber: number): Promise<GithubIssueSnapshot> {
  const octokit = await getInstallationClient(owner, repo)
  const full = { mediaType: { format: 'full' } }
  const { data: issue } = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber, ...full })
  const isPull = !!issue.pull_request
  const [comments, pull, reviews, reviewComments, parent, subIssues] = await Promise.all([
    octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number: issueNumber, per_page: 100, ...full }),
    isPull ? octokit.rest.pulls.get({ owner, repo, pull_number: issueNumber, ...full }).then(r => r.data) : null,
    isPull ? octokit.paginate(octokit.rest.pulls.listReviews, { owner, repo, pull_number: issueNumber, per_page: 100, ...full }) : [],
    isPull ? octokit.paginate(octokit.rest.pulls.listReviewComments, { owner, repo, pull_number: issueNumber, per_page: 100, ...full }) : [],
    octokit.request('GET /repos/{owner}/{repo}/issues/{issue_number}/parent', { owner, repo, issue_number: issueNumber })
      .then(r => ({ number: r.data.number as number, title: r.data.title as string }), () => null),
    octokit.request('GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues', { owner, repo, issue_number: issueNumber, per_page: 100 })
      .then(r => (r.data as { number: number, title: string }[]).map(i => ({ number: i.number, title: i.title })), () => []),
  ])
  return { issue, comments, pull, reviews, reviewComments, parent, subIssues }
}

// Signed or public links: the installation token must not go along.
export async function downloadGithubUpload(url: string): Promise<Buffer> {
  return Buffer.from(await ofetch<ArrayBuffer, 'arrayBuffer'>(url, { responseType: 'arrayBuffer', timeout: 60_000 }))
}

export async function listRepoLabels(owner: string, repo: string): Promise<string[]> {
  const octokit = await getInstallationClient(owner, repo)
  const labels = await octokit.paginate(octokit.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 })
  return labels.map(l => l.name)
}

export async function listRepoAssignees(owner: string, repo: string): Promise<string[]> {
  const octokit = await getInstallationClient(owner, repo)
  const users = await octokit.paginate(octokit.rest.issues.listAssignees, { owner, repo, per_page: 100 })
  return users.map(u => u.login)
}

export async function addIssueLabels(owner: string, repo: string, issueNumber: number, labels: string[]): Promise<void> {
  const octokit = await getInstallationClient(owner, repo)
  await octokit.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels })
}

export async function removeIssueLabel(owner: string, repo: string, issueNumber: number, label: string): Promise<void> {
  const octokit = await getInstallationClient(owner, repo)
  try {
    await octokit.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: label })
  }
  catch (e) {
    if ((e as { status?: number }).status !== 404) throw e
  }
}

export async function addCommentReaction(owner: string, repo: string, commentId: number, reaction: 'eyes' | '+1'): Promise<void> {
  const octokit = await getInstallationClient(owner, repo)
  await octokit.rest.reactions.createForIssueComment({ owner, repo, comment_id: commentId, content: reaction })
}

export async function createPullRequest(
  owner: string,
  repo: string,
  params: { title: string, body: string, head: string, base: string },
): Promise<{ url: string, number: number, existing: boolean, body: string } | null> {
  const octokit = await getInstallationClient(owner, repo)
  try {
    const { data } = await octokit.rest.pulls.create({ owner, repo, ...params })
    return { url: data.html_url, number: data.number, existing: false, body: params.body }
  }
  catch (e) {
    if (/No commits between/i.test((e as Error).message)) return null
    if (!/A pull request already exists/i.test((e as Error).message)) throw e
    const { data } = await octokit.rest.pulls.list({ owner, repo, head: `${owner}:${params.head}`, state: 'open' })
    if (!data[0]) throw e
    return { url: data[0].html_url, number: data[0].number, existing: true, body: data[0].body ?? '' }
  }
}

export async function updatePullRequest(owner: string, repo: string, number: number, params: { body: string }): Promise<void> {
  const octokit = await getInstallationClient(owner, repo)
  await octokit.rest.pulls.update({ owner, repo, pull_number: number, ...params })
}
