import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { parseEnvText } from '#shared/utils/env'
import { resolveEnv } from '#shared/utils/env-spec'

// The database of the running instance stays closed.
vi.hoisted(() => {
  process.env.KNECHT_DB_PATH = `/tmp/knecht-site-address-${process.pid}.db`
})
const { writeDdevConfig } = await import('#server/daemon/ddev')
const { ensurePackageCache, ensureSharedWebImage } = await import('#server/daemon/sandbox')
const { checkoutReader, detectEnv } = await import('#server/utils/env-detect')
const { dataDir, packageCacheVolume } = await import('#server/utils/storage')

const TYPES = ['craftcms', 'laravel', 'shopware6', 'wp-bedrock', 'drupal11', 'typo3', 'cakephp', 'asterios']
const ENV_FILES = ['.env', '.env.local', 'config/.env']
const FIRST_SESSION = 990_000_000
const shared = { projectId: 990_000_000, folders: [] }

// Docker mounts the checkouts, so they lie where it can see them.
mkdirSync(join(dataDir(), 'e2e'), { recursive: true })
const root = mkdtempSync(join(dataDir(), 'e2e', 'site-address-'))
afterAll(async () => {
  await execa('docker', ['volume', 'rm', '-f', packageCacheVolume(shared.projectId)], { reject: false })
  rmSync(root, { recursive: true, force: true })
  rmSync(join(tmpdir(), `knecht-site-address-${process.pid}.db`), { force: true })
})

// What ddev takes for the address of the site must not reach the app, whatever name a new ddev version gives it.
describe.each(TYPES.map((type, i) => ({ type, sessionId: FIRST_SESSION + i })))('a $type project', ({ type, sessionId }) => {
  it('knows its preview address and not the one of ddev', { timeout: 180_000 }, async () => {
    const dir = join(root, type)
    for (const folder of ['.ddev', 'web', 'config']) mkdirSync(join(dir, folder), { recursive: true })
    writeFileSync(join(dir, '.ddev', 'config.yaml'), `name: site-address\ntype: ${type}\ndocroot: web\nomit_containers: [db]\n`)
    writeFileSync(join(dir, 'web', 'index.php'), '<?php echo json_encode(getenv());')
    writeFileSync(join(dir, 'config', 'bootstrap.php'), '<?php')
    for (const example of ['.env.example', 'config/.env.example']) writeFileSync(join(dir, example), 'APP_NAME=demo\n')

    await ensurePackageCache(shared.projectId)
    await ensureSharedWebImage()
    await writeDdevConfig(dir, { sessionId, env: resolveEnv(detectEnv(checkoutReader(dir), 'shop'), {}), envVars: [], urlMode: 'env', shared })
    const config = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')) as { name: string }
    try {
      await execa('ddev', ['start', '-y'], { cwd: dir })
      const { stdout } = await execa('docker', ['exec', `ddev-${config.name}-web`, 'curl', '-s', 'http://localhost/index.php'])
      const seen = JSON.parse(stdout) as Record<string, string>
      const isDdevs = (value: string) => /https?:\/\/127\.0\.0\.1/.test(value)

      expect(Object.entries(seen).filter(([, value]) => isDdevs(value))).toEqual([])
      const written = ENV_FILES.filter(file => existsSync(join(dir, file))).flatMap(file => parseEnvText(readFileSync(join(dir, file), 'utf8')))
      for (const { key } of written.filter(v => isDdevs(v.value))) expect(seen[key], key).toContain(new URL(seen.KNECHT_PREVIEW_URL!).host)
      expect(seen.DRUSH_OPTIONS_URI).toBe(seen.KNECHT_PREVIEW_URL)
    }
    finally {
      await execa('ddev', ['delete', '-Oy', config.name], { reject: false })
    }
  })
})
