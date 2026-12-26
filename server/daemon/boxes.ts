import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Docker from 'dockerode'
import { execa } from 'execa'
import { getProject } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { projectSharedDir } from '#server/utils/storage'

// Shared with boxes/bin/box.sh. No box mounts it.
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
  writeFileSync(state(`${sessionId}.shared`), projectSharedDir(project.id))
  await execa('box', ['create', String(sessionId)])
}
