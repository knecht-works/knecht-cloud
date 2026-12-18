import type * as GithubApp from '#server/utils/github-app'
import type { GithubIssueSnapshot } from '#server/utils/github-app'
import { notFaked, registerFake } from './registry'

export type GithubEvent
  = | { op: 'read-tree', dir: string }
    | { op: 'read-blob', sha: string }
    | { op: 'snapshot' | 'labels', issue?: number }

interface RepoFile { content: string, mode?: string }

function emptyRepo() {
  return { sha: 'sha-1', files: {} as Record<string, RepoFile> }
}

export const github = registerFake({
  token: 'test-token',
  bot: { name: 'Knecht Test', email: 'test@knecht.works' } as { name: string, email: string } | null,
  repo: emptyRepo(),
  labels: [] as string[],
  issues: new Map<number, GithubIssueSnapshot>(),
  uploads: new Map<string, Buffer>(),
  comments: [] as { owner: string, repo: string, issue: number, body: string }[],
  labelsAdded: [] as { issue: number, label: string }[],
  labelsRemoved: [] as { issue: number, label: string }[],
  reactions: [] as { commentId: number, reaction: string }[],
  pullRequests: [] as { owner: string, repo: string, title: string, body: string, head: string, base: string }[],
  pullRequestUpdates: [] as { number: number, body: string }[],
  // null: GitHub answers "No commits between", so no pull request is opened.
  openPullRequest: null as null | { url: string, number: number },
  reads: [] as GithubEvent[],
  around: null as null | (<T>(event: GithubEvent, apply: () => T) => Promise<T>),

  reset() {
    this.token = 'test-token'
    this.bot = { name: 'Knecht Test', email: 'test@knecht.works' }
    this.repo = emptyRepo()
    this.labels = []
    this.issues.clear()
    this.uploads.clear()
    this.comments = []
    this.labelsAdded = []
    this.labelsRemoved = []
    this.reactions = []
    this.pullRequests = []
    this.pullRequestUpdates = []
    this.openPullRequest = null
    this.reads = []
    this.around = null
  },
})

async function read<T>(event: GithubEvent, apply: () => T): Promise<T> {
  github.reads.push(event)
  return github.around ? github.around(event, apply) : apply()
}

export const module = {
  getInstallationClient: () => notFaked('getInstallationClient'),
  listAppRepositories: () => notFaked('listAppRepositories'),
  listRepoBranches: () => notFaked('listRepoBranches'),
  listRepoFolders: () => notFaked('listRepoFolders'),
  listRepoAssignees: () => notFaked('listRepoAssignees'),

  getInstallationToken: async () => github.token,
  getBotIdentity: async () => github.bot,

  readRepoTree: (_owner: string, _repo: string, _branch: string, dir = '', skipSha?: string) => read({ op: 'read-tree', dir }, (): GithubApp.RepoTreeResult => {
    const { sha, files } = github.repo
    if (skipSha && skipSha === sha) return { status: 'unchanged', sha }
    const prefix = dir ? `${dir}/` : ''
    const entries = Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, f]) => ({ path: path.slice(prefix.length), mode: f.mode ?? '100644', size: f.content.length, sha: `blob:${path}` }))
    if (dir && !entries.length) return { status: 'missing-dir', sha }
    return { status: 'ok', sha, entries }
  }),
  readRepoBlob: (_owner: string, _repo: string, sha: string) => read({ op: 'read-blob', sha }, () => {
    const file = github.repo.files[sha.slice('blob:'.length)]
    if (!file) throw new Error(`No blob ${sha}`)
    return Buffer.from(file.content)
  }),

  getIssueSnapshot: (_owner: string, _repo: string, issue: number) => read({ op: 'snapshot', issue }, () => {
    const snapshot = github.issues.get(issue)
    if (!snapshot) throw Object.assign(new Error(`Issue ${issue} not found`), { status: 404 })
    return snapshot
  }),
  downloadGithubUpload: async (url: string) => {
    const upload = github.uploads.get(url)
    if (!upload) throw new Error(`404 ${url}`)
    return upload
  },
  listRepoLabels: () => read({ op: 'labels' }, () => github.labels),

  createIssueComment: async (owner: string, repo: string, issue: number, body: string) => {
    github.comments.push({ owner, repo, issue, body })
    return { url: `https://github.com/${owner}/${repo}/issues/${issue}#comment-${github.comments.length}` }
  },
  addIssueLabels: async (_owner: string, _repo: string, issue: number, labels: string[]) => {
    github.labelsAdded.push(...labels.map(label => ({ issue, label })))
  },
  removeIssueLabel: async (_owner: string, _repo: string, issue: number, label: string) => {
    github.labelsRemoved.push({ issue, label })
  },
  addCommentReaction: async (_owner: string, _repo: string, commentId: number, reaction: 'eyes' | '+1') => {
    github.reactions.push({ commentId, reaction })
  },
  createPullRequest: async (owner: string, repo: string, params: { title: string, body: string, head: string, base: string }) => {
    github.pullRequests.push({ owner, repo, ...params })
    const open = github.openPullRequest
    return open ? { ...open, existing: false, body: params.body } : null
  },
  updatePullRequest: async (_owner: string, _repo: string, number: number, { body }: { body: string }) => {
    github.pullRequestUpdates.push({ number, body })
  },
} satisfies typeof GithubApp
