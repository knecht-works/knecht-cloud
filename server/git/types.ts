import type { Project } from '#server/db/schema'
import type { SetupGuess } from '#shared/utils/setup'
import type { ProjectMeta } from '#server/utils/framework'
import type { RepoProvider } from '#shared/utils/integrations'

export type GitRepo = Pick<Project, 'repoProvider' | 'owner' | 'name' | 'fullName'>

export interface GitCredentials {
  cloneUrl: string
  username: string
  token: string
}

export interface PullRequest {
  url: string
  number: number
  existing: boolean
  body: string
}

export interface RemoteRepo {
  repoId: string
  owner: string
  name: string
  fullName: string
  private: boolean
  defaultBranch: string
  description: string | null
}

export interface GitProvider {
  id: RepoProvider
  credentials(repo: GitRepo): Promise<GitCredentials>
  repoUrl(repo: GitRepo): string
  branchUrl(repo: GitRepo, branch: string): string
  listRepos(): Promise<RemoteRepo[]>
  listBranches(repo: GitRepo): Promise<string[]>
  listLabels(repo: GitRepo): Promise<string[]>
  listAssignees(repo: GitRepo): Promise<string[]>
  // null when the branch has no commits over the base.
  createPullRequest(repo: GitRepo, params: { head: string, base: string, title: string, body: string }): Promise<PullRequest | null>
  updatePullRequest(repo: GitRepo, number: number, params: { body: string }): Promise<void>
  commentOnPullRequest(repo: GitRepo, number: number, body: string): Promise<{ url: string }>
  projectMeta(repo: GitRepo, ref?: string): Promise<ProjectMeta>
  // The stack and what to suggest for a new project. Never stored, so a better rule changes no existing project.
  projectSetup(repo: GitRepo, ref?: string): Promise<ProjectMeta & { setup: SetupGuess }>
  // The files directly in `dir` by name; empty when the directory does not exist.
  readDir(repo: GitRepo, dir: string, ref?: string): Promise<Record<string, string>>
  // Null when the file does not exist.
  readFile(repo: GitRepo, path: string, ref?: string): Promise<string | null>
  // The blob SHA of every file directly in `dir` by name; empty when the directory does not exist.
  fileShas(repo: GitRepo, dir: string, ref?: string): Promise<Record<string, string>>
}
