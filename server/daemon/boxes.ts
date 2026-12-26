import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Docker from 'dockerode'
import { execa } from 'execa'
import { checkoutHead } from '#server/daemon/git'
import { getProject } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { projectSharedDir, sessionCheckoutDir } from '#server/utils/storage'

// Shared with boxes/bin/box.sh. No box mounts it, so a session cannot choose its own base.
const STATE = '/data/knecht/boxes'
const state = (name: string) => join(STATE, name)

export function boxesEnabled(): boolean {
  return process.env.KNECHT_BOXES === '1'
}

export function sessionDocker(sessionId: number): Docker {
  return boxesEnabled()
    ? new Docker({ host: `10.77.0.${100 + Number(readFileSync(state(`${sessionId}.slot`), 'utf8'))}`, port: 2375, protocol: 'http' })
    : new Docker({ socketPath: '/var/run/docker.sock' })
}

function sessionProject(sessionId: number) {
  const session = getSessionRow(sessionId)
  return session && getProject(session.projectId)
}

export async function ensureBox(sessionId: number): Promise<void> {
  const project = boxesEnabled() && sessionProject(sessionId)
  if (!project) return
  writeFileSync(state(`${sessionId}.key`), createHash('sha256').update(project.fullName).digest('hex').slice(0, 12))
  writeFileSync(state(`${sessionId}.shared`), projectSharedDir(project.id))
  await execa('box', ['create', String(sessionId)])
}

// Everything a boot's result depends on. Nothing is judged harmless: any difference runs the boot commands.
export async function bootFingerprint(sessionId: number, commands: (string | undefined)[], dbVolume: string | undefined): Promise<string | null> {
  const project = boxesEnabled() && sessionProject(sessionId)
  const head = project && await checkoutHead(sessionCheckoutDir(sessionId))
  if (!project || !head) return null
  const { envVars, phpVersion, nodeVersion, packageManager, database, devServer, previewPort, sharedFolders, urlMode } = project
  const inputs = { head, commands, dbVolume, envVars, phpVersion, nodeVersion, packageManager, database, devServer, previewPort, sharedFolders, urlMode }
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

export function baseMatches(sessionId: number, fingerprint: string | null): boolean {
  if (!fingerprint) return false
  const file = state(`${sessionId}.base`)
  const matches = existsSync(file) && readFileSync(file, 'utf8').trim() === fingerprint
  // The box holds the database as imported and as the boot commands left it.
  if (matches) writeFileSync(state(`${sessionId}.match`), '')
  else rmSync(state(`${sessionId}.match`), { force: true })
  return matches
}

export async function applyBase(sessionId: number): Promise<void> {
  await execa('box', ['apply-base', String(sessionId)])
}

// boxes/host/make-base.sh turns this session into the project's base.
export function recordBoot(sessionId: number, fingerprint: string, dbVolume: string | undefined): void {
  writeFileSync(state(`${sessionId}.boot`), `${fingerprint}\n${dbVolume ?? ''}\n`)
}
