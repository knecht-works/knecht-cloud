import { isDeepStrictEqual } from 'node:util'
import type { Octokit } from 'octokit'
import semver from 'semver'
import { FRAMEWORKS } from '#shared/utils/frameworks'
import type { EnvVar } from '#shared/utils/env'
import type { DdevEnv, Project } from '#server/db/schema'
import { getProject, setProjectMeta } from '#server/stores/projects'
import { detectEnv, parseDdevConfig, repoShipsDdevConfig, type ReadFile } from '#server/utils/env-detect'
import { suggestBootCommands, suggestDevServer, type SuggestedDevServer } from '#server/utils/boot-commands'
import { suggestEnvVars } from '#server/utils/env-example'
import { fetchFrameworkVersion, repoReader } from '#server/utils/github'
import { gitProvider } from '#server/git'

export interface ProjectMeta {
  framework: string | null
  frameworkVersion: string | null
  ddevEnv: DdevEnv
  suggestedEnvVars?: EnvVar[]
  suggestedBootCommands?: string
  suggestedDevServer?: SuggestedDevServer | null
}

interface DetectedFramework {
  id: string
  composer?: string
  npmRange?: string
}

function readDeps(read: ReadFile, path: string, keys: string[]): Record<string, unknown> {
  const text = read(path)
  if (!text) return {}
  try {
    const json = JSON.parse(text) as Record<string, Record<string, unknown> | undefined>
    return Object.assign({}, ...keys.map(k => json[k] ?? {}))
  }
  catch {
    return {}
  }
}

export function detectFramework(read: ReadFile): DetectedFramework | null {
  const composer = readDeps(read, 'composer.json', ['require'])
  const npm = readDeps(read, 'package.json', ['dependencies', 'devDependencies'])
  for (const fw of FRAMEWORKS) {
    const composerPkg = fw.composer?.find(p => p in composer)
    if (composerPkg) return { id: fw.id, composer: composerPkg }
    const npmPkg = fw.npm?.find(p => p in npm)
    if (npmPkg) return { id: fw.id, npmRange: String(npm[npmPkg]) }
  }
  return null
}

function packageManagerField(read: ReadFile): string | null {
  try {
    return (JSON.parse(read('package.json') ?? 'null') as { packageManager?: string } | null)?.packageManager ?? null
  }
  catch {
    return null
  }
}

function npmVersion(range: string): string | null {
  const v = semver.validRange(range) ? semver.minVersion(range) : null
  return v ? `${v.major}.${v.minor}` : null
}

export async function resolveProjectMeta(
  octokit: Octokit,
  owner: string,
  name: string,
  ref?: string,
): Promise<ProjectMeta> {
  const read = await repoReader(octokit, owner, name, ref)
  const detected = detectEnv(read, name)
  const ddevText = read('.ddev/config.yaml')
  const cfg = repoShipsDdevConfig(ddevText) ? parseDdevConfig(ddevText) : null
  const framework = detectFramework(read)
  const frameworkVersion = framework?.composer
    ? await fetchFrameworkVersion(octokit, owner, name, framework.composer, ref)
    : framework?.npmRange ? npmVersion(framework.npmRange) : null
  const detectedFramework = framework?.id ?? cfg?.type ?? null
  return {
    framework: detectedFramework,
    frameworkVersion,
    ddevEnv: {
      webserver: cfg?.webserver ?? null,
      phpVersion: detected.fields.phpVersion?.value ?? null,
      dbType: cfg?.dbType ?? null,
      dbVersion: cfg?.dbVersion ?? null,
      nodeVersion: detected.fields.nodeVersion?.value ?? null,
      packageManager: packageManagerField(read),
      detected,
    },
    suggestedEnvVars: suggestEnvVars(read),
    suggestedBootCommands: suggestBootCommands(read, detected, detectedFramework),
    suggestedDevServer: suggestDevServer(read, detected, cfg),
  }
}

const lookups = new Map<string, Promise<Project>>()
const retryAt = new Map<number, number>()
const RETRY_MS = 5 * 60_000

// The project with its stack, looked up first if it is still unknown.
export function withKnownStack(project: Project): Promise<Project> {
  if (project.ddevEnv) return Promise.resolve(project)
  const key = `${project.id}:${project.defaultBranch}`
  const running = lookups.get(key)
  if (running) return running
  const lookup = refreshFramework(project).finally(() => lookups.delete(key))
  lookups.set(key, lookup)
  return lookup
}

export function backfillFrameworks(projects: Project[]): void {
  for (const project of projects) {
    if (project.ddevEnv || Date.now() < (retryAt.get(project.id) ?? 0)) continue
    withKnownStack(project).then(
      () => retryAt.delete(project.id),
      () => retryAt.set(project.id, Date.now() + RETRY_MS),
    )
  }
}

// A run checking out the default branch is the moment an upgrade is known to have landed.
export async function refreshFramework(project: Project): Promise<Project> {
  const { framework, frameworkVersion, ddevEnv } = await gitProvider(project).projectMeta(project, project.defaultBranch)
  const current = getProject(project.id)
  const known = current && framework === current.framework && frameworkVersion === current.frameworkVersion && isDeepStrictEqual(ddevEnv, current.ddevEnv)
  if (current?.defaultBranch === project.defaultBranch && !known) setProjectMeta(project.id, { framework, frameworkVersion, ddevEnv })
  return { ...project, framework, frameworkVersion, ddevEnv }
}
