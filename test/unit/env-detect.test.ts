import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkoutReader, detectEnv, normalizeNodeConstraint, normalizeNodeVersion, normalizePhpConstraint, parseDdevConfig, repoShipsDdevConfig } from '#server/utils/env-detect'

const fixture = (name: string) => checkoutReader(join(__dirname, '..', 'fixtures', 'env-detect', name))

describe('detectEnv', () => {
  it('finds nothing in an empty repo: generated, defaults, no warnings', () => {
    expect(detectEnv(fixture('empty'), 'shop')).toEqual({ source: 'generated', fields: {}, warnings: [] })
  })

  describe('composer.json require.php', () => {
    it('never throws on broken JSON: default plus warning', () => {
      const { fields, warnings } = detectEnv(fixture('composer-broken-json'), 'shop')
      expect(fields.phpVersion).toBeUndefined()
      expect(warnings).toEqual([expect.stringContaining('composer.json could not be parsed')])
    })
  })

  describe('node version files', () => {
    it('resolves engines.node >=20 to the ddev default', () => {
      expect(detectEnv(fixture('engines-node'), 'shop').fields.nodeVersion).toEqual({ value: '22', source: 'package.json' })
    })
    it('reads [tools] node from mise.toml', () => {
      expect(detectEnv(fixture('mise-toml'), 'shop').fields.nodeVersion).toEqual({ value: '22', source: 'mise.toml' })
    })
  })

  describe('package manager', () => {
    it('drops the integrity hash Corepack appends to the version', () => {
      const { fields, warnings } = detectEnv(fixture('pm-field-hash'), 'shop')
      expect(fields.packageManager).toEqual({ value: { name: 'yarn', version: '1.22.22' }, source: 'package.json' })
      expect(warnings).toEqual([])
    })

    it('keeps the name but not a pin that is no version', () => {
      const { fields, warnings } = detectEnv(fixture('pm-field-bad-version'), 'shop')
      expect(fields.packageManager).toEqual({ value: { name: 'bun', version: null }, source: 'package.json' })
      expect(warnings).toEqual([expect.stringContaining('latest')])
    })
  })

  describe('.ddev/config.yaml', () => {
    it('a tracked config makes the project a ddev one: hosts, database, versions from the file', () => {
      const { source, fields, warnings } = detectEnv(fixture('ddev-tracked'), 'shop')
      expect(source).toBe('ddev')
      expect(fields.hosts).toEqual({ value: ['demo.ddev.site', 'alpha.ddev.site', 'www.example.com'], source: '.ddev/config.yaml' })
      expect(fields.hasDb).toEqual({ value: true, source: '.ddev/config.yaml' })
      expect(fields.phpVersion).toEqual({ value: '8.3', source: '.ddev/config.yaml' })
      expect(fields.nodeVersion).toEqual({ value: '20', source: '.ddev/config.yaml' })
      expect(warnings).toEqual([])
    })

    it('takes the repo name for the host when the config leaves the name to ddev', () => {
      const read = (path: string) => path === '.ddev/config.yaml' ? 'type: craftcms\nadditional_hostnames: [cp]\n' : null
      expect(detectEnv(read, 'My_Shop').fields.hosts?.value).toEqual(['my-shop.ddev.site', 'cp.ddev.site'])
    })

    it('keeps an unparseable tracked config a ddev project, with a warning and nothing else', () => {
      const { source, fields, warnings } = detectEnv(fixture('ddev-broken'), 'shop')
      expect(source).toBe('ddev')
      expect(fields).toEqual({ hasDb: { value: true, source: '.ddev/config.yaml' } })
      expect(warnings).toEqual([expect.stringContaining('.ddev/config.yaml could not be parsed')])
    })
  })
})

describe('checkoutReader', () => {
  it('reports a missing file as null and rethrows everything else', () => {
    const read = checkoutReader(join(__dirname, '..', 'fixtures', 'env-detect'))
    expect(read('nope/composer.json')).toBeNull()
    // `empty/README.md` is a file, so a path below it is ENOTDIR: missing too.
    expect(read('empty/README.md/x')).toBeNull()
    expect(() => read('empty')).toThrow()
  })
})

describe('parseDdevConfig', () => {
  it('reads the names of the extra exposed web ports, skipping incomplete entries', () => {
    expect(parseDdevConfig('web_extra_exposed_ports:\n  - name: vite\n    container_port: 5173\n    http_port: 5172\n  - name: broken\n')?.extraPorts)
      .toEqual([{ name: 'vite', port: 5173 }])
    expect(parseDdevConfig('name: demo')?.extraPorts).toEqual([])
  })

  it('is null when the YAML does not parse', () => {
    expect(parseDdevConfig('name: [')).toBeNull()
    expect(parseDdevConfig('')).toBeNull()
    expect(parseDdevConfig('just a string')).toBeNull()
  })
})

describe('normalizePhpConstraint', () => {
  it('stays on the default version when that satisfies the constraint', () => {
    expect(normalizePhpConstraint('^8.2')).toBe('8.4')
    expect(normalizePhpConstraint('>=7.4')).toBe('8.4')
  })

  it('otherwise picks the highest version ddev supports', () => {
    expect(normalizePhpConstraint('>=8.5')).toBe('8.6')
    expect(normalizePhpConstraint('^8.1 <8.4')).toBe('8.3')
  })

  it('returns null for constraints nothing satisfies or that do not parse', () => {
    expect(normalizePhpConstraint('>=9')).toBeNull()
    expect(normalizePhpConstraint('php-8')).toBeNull()
  })
})

describe('normalizeNodeVersion', () => {
  it('refuses moving targets and unknown names', () => {
    for (const raw of ['lts/*', 'latest', 'node', 'lts/unobtainium', '']) {
      expect(normalizeNodeVersion(raw)).toBeNull()
    }
  })
})

describe('normalizeNodeConstraint', () => {
  it('otherwise picks the highest known LTS that does', () => {
    expect(normalizeNodeConstraint('^20')).toBe('20')
    expect(normalizeNodeConstraint('20.x')).toBe('20')
    expect(normalizeNodeConstraint('>=24')).toBe('24')
  })

  it('returns null when no known LTS satisfies the range or it does not parse', () => {
    expect(normalizeNodeConstraint('>=26')).toBeNull()
    expect(normalizeNodeConstraint('node-22')).toBeNull()
  })
})

describe('repoShipsDdevConfig', () => {
  it('is true only for a config the repo tracks itself', () => {
    expect(repoShipsDdevConfig(null)).toBe(false)
    expect(repoShipsDdevConfig('#knecht-generated\nname: x')).toBe(false)
    expect(repoShipsDdevConfig('name: demo')).toBe(true)
  })
})
