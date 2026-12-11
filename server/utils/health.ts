import type { Project } from '#server/db/schema'
import type { CoreDependency, LifecycleStatus } from '#shared/utils/health'
import { FRAMEWORKS } from '#shared/utils/frameworks'
import { DATABASE_NAMES, projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'

interface Release {
  name: string
  label: string
  isLts: boolean
  isEoas?: boolean | null
  eoasFrom?: string | null
  isEol?: boolean | null
  eolFrom?: string | null
  latest?: { name: string } | null
}

const DAY_MS = 24 * 60 * 60 * 1000
const FRAMEWORK_PRODUCTS: Record<string, string> = {
  craftcms: 'craft-cms', statamic: 'statamic', kirby: 'kirby', typo3: 'typo3', shopware6: 'shopware', magento2: 'magento', magento: 'magento',
  drupal: 'drupal', wordpress: 'wordpress', silverstripe: 'silverstripe', laravel: 'laravel', nuxt: 'nuxt', next: 'nextjs', vue: 'vue',
}
const DATABASE_PRODUCTS: Record<string, string> = { mysql: 'mysql', mariadb: 'mariadb', postgres: 'postgresql' }

interface Lifecycle {
  releases: Release[]
  source: string | null
}

const cache = new Map<string, { until: number, data: Lifecycle | null }>()
const loading = new Map<string, Promise<Lifecycle | null>>()

function load(product: string): Promise<Lifecycle | null> {
  const running = loading.get(product)
  if (running) return running
  const next = fetch(`https://endoflife.date/api/v1/products/${product}`, { signal: AbortSignal.timeout(10_000) })
    .then(async (res) => {
      if (!res.ok) throw new Error(`endoflife.date answered ${res.status}`)
      const { result } = (await res.json()) as { result: { releases: Release[], links?: { html?: string } } }
      const data = { releases: result.releases, source: result.links?.html ?? null }
      cache.set(product, { until: Date.now() + DAY_MS, data })
      return data
    })
    .catch((error: Error) => {
      console.warn(`[health] ${product}: ${error.message}`)
      // A failed lookup keeps the last data and is tried again within the hour instead of the next day.
      const data = cache.get(product)?.data ?? null
      cache.set(product, { until: Date.now() + DAY_MS / 24, data })
      return data
    })
    .finally(() => loading.delete(product))
  loading.set(product, next)
  return next
}

// Expired data is answered right away and refreshed behind it, so only the very first lookup waits.
function lifecycleOf(product: string): Promise<Lifecycle | null> {
  const hit = cache.get(product)
  if (!hit) return load(product)
  if (hit.until <= Date.now()) void load(product)
  return Promise.resolve(hit.data)
}

export function warmLifecycleData(): void {
  for (const product of new Set([...Object.values(FRAMEWORK_PRODUCTS), ...Object.values(DATABASE_PRODUCTS), 'php', 'nodejs'])) void load(product)
}

// The longest prefix of the version that names a release cycle: 5.12.2 is Craft 5, 8.0.36 is MySQL 8.0.
function cycleOf(releases: Release[], version: string): Release | undefined {
  const parts = version.replace(/^v/i, '').split('.')
  for (let n = parts.length; n > 0; n--) {
    const release = releases.find(r => r.name === parts.slice(0, n).join('.'))
    if (release) return release
  }
  return undefined
}

function statusOf(release: Release): LifecycleStatus {
  if (release.isEol) return 'eol'
  if (release.isEoas) return 'security'
  return release.isLts ? 'lts' : 'active'
}

async function dependency(key: CoreDependency['key'], label: string, version: string, product: string | undefined): Promise<CoreDependency> {
  const lifecycle = product ? await lifecycleOf(product) : null
  const releases = lifecycle?.releases
  const release = releases ? cycleOf(releases, version) : undefined
  return {
    key,
    label,
    version,
    cycle: release?.name ?? null,
    status: release ? statusOf(release) : null,
    activeUntil: release?.eoasFrom ?? null,
    supportedUntil: release?.eolFrom ?? null,
    latest: release?.latest?.name ?? null,
    newestCycle: releases?.[0]?.label ?? null,
    source: lifecycle?.source ?? null,
  }
}

export async function coreDependencies(project: Project): Promise<CoreDependency[]> {
  const e = project.ddevEnv
  const env = resolveEnv(projectDetectedEnv(e), project)
  const ddev = env.source === 'ddev'
  const [dbType, dbVersion] = ddev ? [e?.dbType, e?.dbVersion] : (env.database.value?.split(':') ?? [])
  const php = (ddev ? e?.phpVersion : null) ?? env.phpVersion.value
  const node = (ddev ? e?.nodeVersion : null) ?? env.nodeVersion.value
  const framework = FRAMEWORKS.find(f => f.id === project.framework)
  return Promise.all([
    ...(framework && project.frameworkVersion ? [dependency('framework', framework.label, project.frameworkVersion, FRAMEWORK_PRODUCTS[framework.id])] : []),
    ...(php ? [dependency('php', 'PHP', php, 'php')] : []),
    ...(node ? [dependency('node', 'Node.js', node, 'nodejs')] : []),
    ...(dbType && dbVersion ? [dependency('database', DATABASE_NAMES[dbType as keyof typeof DATABASE_NAMES] ?? dbType, dbVersion, DATABASE_PRODUCTS[dbType])] : []),
  ])
}
