import { resolveProjectMeta } from '#server/utils/framework'
import { readRepoDir, repoReader } from '#server/utils/github'
import { createIssueComment, createPullRequest, updatePullRequest, getInstallationClient, getInstallationToken, listAppRepositories, listRepoAssignees, listRepoBranches, listRepoLabels } from '#server/utils/github-app'
import { guessSetup, SETUP_FILES } from '#server/utils/setup-guess'
import type { GitProvider } from '#server/git/types'

export const githubProvider: GitProvider = {
  id: 'github',

  async credentials(repo) {
    return {
      cloneUrl: `https://github.com/${repo.fullName}.git`,
      username: 'x-access-token',
      token: await getInstallationToken(repo.owner, repo.name),
    }
  },

  repoUrl: repo => `https://github.com/${repo.fullName}`,
  branchUrl: (repo, branch) => `https://github.com/${repo.fullName}/tree/${branch}`,
  async listRepos() {
    return (await listAppRepositories())
      .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
      .map(r => ({
        repoId: String(r.id),
        owner: r.owner.login,
        name: r.name,
        fullName: r.full_name,
        private: r.private,
        defaultBranch: r.default_branch,
        description: r.description,
      }))
  },

  listBranches: repo => listRepoBranches(repo.owner, repo.name),
  listLabels: repo => listRepoLabels(repo.owner, repo.name),
  listAssignees: repo => listRepoAssignees(repo.owner, repo.name),
  createPullRequest: (repo, params) => createPullRequest(repo.owner, repo.name, params),
  updatePullRequest: (repo, number, params) => updatePullRequest(repo.owner, repo.name, number, params),
  commentOnPullRequest: (repo, number, body) => createIssueComment(repo.owner, repo.name, number, body),

  async projectMeta(repo, ref) {
    return resolveProjectMeta(await getInstallationClient(repo.owner, repo.name), repo.owner, repo.name, ref)
  },

  async projectSetup(repo, ref) {
    const octokit = await getInstallationClient(repo.owner, repo.name)
    const read = await repoReader(octokit, repo.owner, repo.name, ref, SETUP_FILES)
    return { ...await resolveProjectMeta(octokit, repo.owner, repo.name, ref, read), setup: guessSetup(read) }
  },

  async readDir(repo, dir, ref) {
    return readRepoDir(await getInstallationClient(repo.owner, repo.name), repo.owner, repo.name, dir, ref)
  },

  async readFile(repo, path, ref) {
    const octokit = await getInstallationClient(repo.owner, repo.name)
    try {
      // Raw, because the JSON form leaves out the content of files over 1 MB, which many lockfiles are.
      const { data } = await octokit.rest.repos.getContent({ owner: repo.owner, repo: repo.name, path, ref, mediaType: { format: 'raw' } })
      return data as unknown as string
    }
    catch (e) {
      if ((e as { status?: number }).status === 404) return null
      throw e
    }
  },

  async fileShas(repo, dir, ref) {
    const octokit = await getInstallationClient(repo.owner, repo.name)
    try {
      const { data } = await octokit.rest.repos.getContent({ owner: repo.owner, repo: repo.name, path: dir, ref })
      return Array.isArray(data) ? Object.fromEntries(data.filter(e => e.type === 'file').map(e => [e.name, e.sha])) : {}
    }
    catch (e) {
      if ((e as { status?: number }).status === 404) return {}
      throw e
    }
  },
}
