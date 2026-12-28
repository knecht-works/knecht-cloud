import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execa } from 'execa'
import type { Project } from '#server/db/schema'
import type { GitCredentials } from '#server/git/types'
import type { ActionRuntime } from '#server/workflows/actions/types'
import { writeBridgeCredentialHelper } from '#server/utils/agent-bridge'
import { getBotIdentity } from '#server/utils/github-app'
import { sessionCheckoutDir, unlockCommand } from '#server/utils/storage'

// A clone, not a worktree: a worktree's .git pointer would dangle inside the
// bind-mounted web container. The token travels as a per-operation header,
// never in the remote URL or the run log.
export async function prepareSessionCheckout(
  project: Project,
  sessionId: number,
  credentials: GitCredentials,
  onLog: (line: string) => void,
  branch: string = project.defaultBranch,
  base: string = project.defaultBranch,
): Promise<string> {
  const dir = sessionCheckoutDir(sessionId)

  try {
    if (existsSync(join(dir, '.git'))) {
      onLog(`Reusing checkout at ${dir}\n`)
    }
    else {
      const header = authHeader(credentials)
      const auth = `${header.key}=${header.value}`
      // Session branches stay local until a PR pushes them; a base branch must exist.
      const branchOnOrigin = branch === project.defaultBranch || await remoteHasBranch(auth, credentials.cloneUrl, branch)
      if (!branchOnOrigin && branch === base) {
        throw new Error(`Branch ${base} does not exist in ${project.fullName}`)
      }
      if (branchOnOrigin) {
        onLog(`Cloning ${project.fullName} (${branch})…\n`)
      }
      else {
        onLog(`${branch} is not on origin, starting it fresh from ${base}\n`)
      }
      await git(['-c', auth, 'clone', '--depth', '1', '--branch', branchOnOrigin ? branch : base, credentials.cloneUrl, dir])
      if (!branchOnOrigin) await git(['-C', dir, 'checkout', '-q', '-b', branch])
      // DDEV rewrites this file on every start. Git refuses when the repo does not commit it, and then it is ignored.
      await git(['-C', dir, 'update-index', '--skip-worktree', '.ddev/.env.web']).catch(() => {})
    }

    await configureCheckout(dir, sessionId)
    return dir
  }
  catch (e) {
    // The run log is UI-visible.
    throw new Error(redact(String((e as Error).message), credentials), { cause: e })
  }
}

async function configureCheckout(dir: string, sessionId: number): Promise<void> {
  const identity = (await getBotIdentity()) ?? FALLBACK_IDENTITY
  await git(['-C', dir, 'config', 'user.name', identity.name])
  await git(['-C', dir, 'config', 'user.email', identity.email])
  await git(['-C', dir, 'config', 'push.autoSetupRemote', 'true'])
  await writeBridgeCredentialHelper(dir, sessionId)
}

function basicAuth(credentials: GitCredentials): string {
  return Buffer.from(`${credentials.username}:${credentials.token}`).toString('base64')
}

function authHeader(credentials: GitCredentials): { key: string, value: string } {
  return {
    key: `http.${new URL(credentials.cloneUrl).origin}/.extraheader`,
    value: `Authorization: Basic ${basicAuth(credentials)}`,
  }
}

// rev-parse runs no hooks, filters or fsmonitor, so reading HEAD on the host is safe.
export async function checkoutHead(dir: string): Promise<string | null> {
  const { stdout, exitCode } = await execa('git', ['-C', dir, 'rev-parse', '--verify', '-q', 'HEAD'], { reject: false })
  return exitCode === 0 ? stdout.trim() : null
}

// Everything below runs inside the sandbox: the sandbox can write .git, and git
// on the host would run its hooks, fsmonitor and filters with Knecht's privileges.
type Sandbox = ActionRuntime['sandbox']

export async function createBranch(sandbox: Sandbox, name: string): Promise<void> {
  await sandbox.exec(['git', 'checkout', '-b', name])
}

// The agent creates branches with plain git, so a DB-tracked branch would go stale.
export async function currentBranch(sandbox: Sandbox): Promise<string> {
  return (await sandbox.exec(['git', 'rev-parse', '--abbrev-ref', 'HEAD'])).trim()
}

export interface CommitIdentity { name: string, email: string }
// Not users.noreply.github.com: knecht@... there belongs to an unrelated real account.
const FALLBACK_IDENTITY: CommitIdentity = { name: 'Knecht', email: 'noreply@knecht.works' }

export async function commitAll(
  sandbox: Sandbox,
  message: string,
  opts?: { identity?: CommitIdentity | null, paths?: string[] },
): Promise<string | null> {
  if (opts?.paths?.length) await sandbox.exec(['git', 'add', '--', ...opts.paths])
  else await sandbox.exec(['git', 'add', '-A'])
  const staged = await sandbox.exec(['git', 'diff', '--cached', '--name-only'])
  if (!staged.trim()) return null
  const identity = opts?.identity ?? FALLBACK_IDENTITY
  await sandbox.exec([
    'git',
    '-c', `user.name=${identity.name}`,
    '-c', `user.email=${identity.email}`,
    'commit', '-m', message,
  ])
  return (await sandbox.exec(['git', 'rev-parse', 'HEAD'])).trim()
}

function authEnv(credentials: GitCredentials): Record<string, string> {
  const auth = authHeader(credentials)
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: auth.key,
    GIT_CONFIG_VALUE_0: auth.value,
  }
}

export async function pushBranch(sandbox: Sandbox, branch: string, credentials: GitCredentials): Promise<void> {
  try {
    await sandbox.exec(['git', 'push', 'origin', `HEAD:refs/heads/${branch}`], { env: authEnv(credentials) })
  }
  catch (e) {
    throw new Error(redact(String((e as Error).message), credentials), { cause: e })
  }
}

async function remoteCommit(sandbox: Sandbox, branch: string, credentials: GitCredentials): Promise<string | null> {
  try {
    return (await sandbox.exec(['git', 'ls-remote', 'origin', `refs/heads/${branch}`], { env: authEnv(credentials) })).split(/\s/)[0] || null
  }
  catch (e) {
    throw new Error(redact(String((e as Error).message), credentials), { cause: e })
  }
}

// Asks the remote: a session's clone tracks one branch only, so git does not note there what was pushed.
export async function isPushed(sandbox: Sandbox, credentials: GitCredentials): Promise<boolean> {
  const head = (await sandbox.exec(['git', 'rev-parse', 'HEAD'])).trim()
  return await remoteCommit(sandbox, await currentBranch(sandbox), credentials) === head
}

// Returns the commit the checkout now starts from. Commits made after the attempt ended belong to later work and stay.
export async function discardAttempt(sandbox: Sandbox, startSha: string | null, endSha: string | null, credentials: GitCredentials, log: (text: string) => void): Promise<string> {
  const head = (await sandbox.exec(['git', 'rev-parse', 'HEAD'])).trim()
  let target = head
  if (startSha && startSha !== head) {
    if (endSha === head) target = await attemptStart(sandbox, startSha, head, credentials, log)
    else log(`The checkout changed after the previous attempt ended: keeping its commits\n`)
  }
  await sandbox.exec(unlockCommand('.')).catch(() => {})
  await sandbox.exec(['git', 'reset', '--hard', target])
  await sandbox.exec(['git', 'clean', '-fdq'])
  return target
}

// Never behind the remote branch: a pushed commit may already sit in a pull request.
async function attemptStart(sandbox: Sandbox, start: string, head: string, credentials: GitCredentials, log: (text: string) => void): Promise<string> {
  if (!await isAncestor(sandbox, start, head)) {
    log(`The checkout moved off the commit the previous attempt started from: keeping its commits\n`)
    return head
  }
  const branch = await currentBranch(sandbox)
  let pushed: string | null
  try {
    pushed = await remoteCommit(sandbox, branch, credentials)
  }
  catch (e) {
    log(`Could not check what the previous attempt pushed, keeping its commits: ${(e as Error).message}\n`)
    return head
  }
  if (pushed && pushed !== start && await isAncestor(sandbox, start, pushed) && await isAncestor(sandbox, pushed, head)) {
    log(`The previous attempt already pushed to ${branch}: keeping the pushed commits\n`)
    return pushed
  }
  return start
}

function isAncestor(sandbox: Sandbox, ancestor: string, commit: string): Promise<boolean> {
  return sandbox.exec(['git', 'merge-base', '--is-ancestor', ancestor, commit]).then(() => true, () => false)
}

async function remoteHasBranch(auth: string, cloneUrl: string, branch: string): Promise<boolean> {
  const { stdout } = await git(['-c', auth, 'ls-remote', '--heads', cloneUrl, `refs/heads/${branch}`])
  return stdout.trim() !== ''
}

function git(args: string[]) {
  return execa('git', args)
}

function redact(text: string, credentials: GitCredentials): string {
  if (!credentials.token) return text
  // git may echo either the raw token or its base64 header form in an error.
  return text.split(credentials.token).join('***').split(basicAuth(credentials)).join('***')
}
