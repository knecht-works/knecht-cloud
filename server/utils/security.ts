import { loadNotices, loadVersions, parseComposerIgnores, parseLockfile, parseManifest, planUpdates, type Ecosystem, type Finding, type InstalledPackage, type Manifest, type PlannedFix } from '@knecht-works/bote'
import { gitProvider } from '#server/git'
import { createVendorCache } from '#server/integrations/vendor-fetch'
import type { Project } from '#server/db/schema'
import { frameworkEcosystem } from '#shared/utils/frameworks'
import { getSecurityPlan, saveSecurityPlan } from '#server/stores/security-plans'
import { SECURITY_FIX_KINDS, SEVERITY_ORDER, worstSeverity, type LockManager, type ProjectSecurity, type SecurityFix, type SecurityFixKind, type SecurityIssue, type SecurityPlan } from '#shared/utils/security'

// In the order env-detect picks the package manager, so a stale package-lock.json next to pnpm-lock.yaml loses.
const LOCKFILES: { ecosystem: Ecosystem, manager: LockManager, lockfile: string, manifest: string }[] = [
  { ecosystem: 'Packagist', manager: 'composer', lockfile: 'composer.lock', manifest: 'composer.json' },
  { ecosystem: 'npm', manager: 'pnpm', lockfile: 'pnpm-lock.yaml', manifest: 'package.json' },
  { ecosystem: 'npm', manager: 'yarn', lockfile: 'yarn.lock', manifest: 'package.json' },
  { ecosystem: 'npm', manager: 'npm', lockfile: 'package-lock.json', manifest: 'package.json' },
]

const noticesCache = createVendorCache(15 * 60 * 1000)
const loadAllNotices = () => noticesCache.cached('notices', () => loadNotices())
const versionsCache = createVendorCache(60 * 60 * 1000)

const toIssue = (f: Finding): SecurityIssue => ({ id: f.id, title: f.title, url: f.url, severity: f.severity })
const unique = (issues: SecurityIssue[]) => [...new Map(issues.map(i => [i.id, i])).values()]

function toFix(kind: SecurityFixKind, fix: Pick<PlannedFix, 'package' | 'installed' | 'closes' | 'open'> & { target: string | null }, extra: Partial<SecurityFix> = {}): SecurityFix {
  const closes = unique(fix.closes.map(toIssue))
  const remaining = unique(fix.open.map(toIssue)).filter(i => !closes.some(c => c.id === i.id))
  return { kind, package: fix.package, installed: fix.installed, target: fix.target, severity: worstSeverity([...closes, ...remaining]), closes, remaining, ...extra }
}

// A lockfile that fails to parse (a malformed commit, an unexpected format) is skipped, not fatal.
function packagesFrom(filename: string, content: string | null): InstalledPackage[] | null {
  if (!content) return null
  try {
    return parseLockfile(filename, content)
  }
  catch {
    return null
  }
}

function manifestFrom(filename: string, content: string | null): Manifest {
  if (!content) return { requires: {}, platform: {} }
  try {
    return parseManifest(filename, content)
  }
  catch {
    return { requires: {}, platform: {} }
  }
}

function ignoreIdsFrom(content: string | null): string[] {
  if (!content) return []
  try {
    return parseComposerIgnores(content)
  }
  catch {
    return []
  }
}

async function planFor(source: typeof LOCKFILES[number], packages: InstalledPackage[], manifest: string | null): Promise<SecurityPlan> {
  const { ecosystem, manager } = source
  const { requires, platform } = manifestFrom(source.manifest, manifest)
  const plan = await planUpdates(ecosystem, packages, await loadAllNotices(), {
    roots: requires,
    platform,
    // require-dev is never deployed; a Node build bundles devDependencies too.
    dev: manager === 'composer' ? false : undefined,
    ignoreIds: manager === 'composer' ? ignoreIdsFrom(manifest) : [],
    versions: name => versionsCache.cached(`${ecosystem}:${name}`, () => loadVersions(ecosystem, name)),
  })

  const fixes = [
    ...plan.updates.map(u => toFix('update', {
      ...u,
      closes: [...u.closes, ...u.unlocks.flatMap(f => f.closes)],
      open: [...u.open, ...u.unlocks.flatMap(f => f.open)],
    }, {
      constraint: u.constraintAllows ? undefined : u.constraint,
      unlocks: u.unlocks.map(f => ({ package: f.package, installed: f.installed, target: f.target })),
    })),
    ...plan.transitive.map(f => toFix('transitive', f)),
    ...plan.blocked.map(f => toFix('blocked', f, { blockedBy: f.blockedBy })),
    ...plan.unresolved.map(f => toFix('unresolved', f, { blockedBy: f.blockedBy })),
    ...plan.unfixed.map(f => toFix('unfixed', { ...f, target: null, closes: [] })),
  ]
  return {
    ecosystem,
    manager,
    fixes: fixes.sort((a, b) =>
      SECURITY_FIX_KINDS.indexOf(a.kind) - SECURITY_FIX_KINDS.indexOf(b.kind)
      || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
      || a.package.localeCompare(b.package)),
  }
}

// "packageManager": "pnpm@9.1.0" names the lockfile that counts when the repository has several.
function packageManagerOf(content: string | null): string | null {
  try {
    const { packageManager } = JSON.parse(content ?? '{}') as { packageManager?: unknown }
    return typeof packageManager === 'string' ? packageManager.split('@')[0]! : null
  }
  catch {
    return null
  }
}

async function planProject(project: Project, sources: typeof LOCKFILES): Promise<ProjectSecurity> {
  const git = gitProvider(project)
  const paths = [...new Set(sources.flatMap(s => [s.lockfile, s.manifest]))]
  const files = new Map(await Promise.all(paths.map(async path => [path, await git.readFile(project, path, project.defaultBranch)] as const)))

  const preferred = packageManagerOf(files.get('package.json') ?? null)
  const plans: SecurityPlan[] = []
  const planned = new Set<Ecosystem>()
  for (const source of [...sources.filter(s => s.manager === preferred), ...sources.filter(s => s.manager !== preferred)]) {
    const packages = planned.has(source.ecosystem) ? null : packagesFrom(source.lockfile, files.get(source.lockfile) ?? null)
    if (!packages) continue
    planned.add(source.ecosystem)
    plans.push(await planFor(source, packages, files.get(source.manifest) ?? null))
  }
  return { plans }
}

// Planning asks the registry about every package, so a plan is kept as long as the files it was made from,
// in memory and in the database for after a restart. Past PLAN_FRESH_MS it is still answered while a new
// one picks up the notices published since.
const PLAN_FRESH_MS = 60 * 60 * 1000
const planCache = new Map<number, { key: string, at: number, value: Promise<ProjectSecurity> }>()

function startPlan(projectId: number, key: string, load: () => Promise<ProjectSecurity>) {
  const entry = { key, at: Date.now(), value: load() }
  entry.value.then(result => saveSecurityPlan(projectId, key, result, new Date(entry.at)), () => {})
  return entry
}

function cachedPlan(projectId: number, key: string, load: () => Promise<ProjectSecurity>): Promise<ProjectSecurity> {
  let hit = planCache.get(projectId)
  if (hit?.key !== key) {
    const stored = getSecurityPlan(projectId)
    hit = stored?.key === key ? { key, at: stored.plannedAt.getTime(), value: Promise.resolve(stored.plan) } : undefined
  }
  if (!hit) {
    const entry = startPlan(projectId, key, load)
    planCache.set(projectId, entry)
    entry.value.catch(() => {
      if (planCache.get(projectId) === entry) planCache.delete(projectId)
    })
    return entry.value
  }
  planCache.set(projectId, hit)
  if (Date.now() - hit.at > PLAN_FRESH_MS) {
    hit.at = Date.now()
    const next = startPlan(projectId, key, load)
    next.value.then(() => planCache.set(projectId, next), () => {})
  }
  return hit.value
}

export async function projectSecurity(project: Project): Promise<ProjectSecurity> {
  const ecosystem = frameworkEcosystem(project.framework)
  const shas = await gitProvider(project).fileShas(project, '', project.defaultBranch)
  const sources = LOCKFILES.filter(s => (ecosystem === null || s.ecosystem === ecosystem) && shas[s.lockfile])
  const key = [`${project.repoProvider}:${project.repoId}`, project.defaultBranch, ...sources.flatMap(s => [s.lockfile, s.manifest]).map(path => `${path}@${shas[path] ?? ''}`)].join(' ')
  return cachedPlan(project.id, key, () => planProject(project, sources))
}
