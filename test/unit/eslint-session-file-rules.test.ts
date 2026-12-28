import { describe, expect, it } from 'vitest'
import { Linter, type Rule } from 'eslint'
import { sessionFiles } from '../../eslint/session-file-rules.mjs'

function problems(code: string): number {
  const plugins = { knecht: { rules: { 'session-files': sessionFiles as Rule.RuleModule } } }
  return new Linter({ configType: 'flat' }).verify(code, { plugins, rules: { 'knecht/session-files': 'error' } }).length
}

const FS = 'import { existsSync, readFileSync } from \'node:fs\'\n'

describe('session-files', () => {
  it.each([
    ['a file of the checkout', `${FS}readFileSync(join(sessionCheckoutDir(1), 'a'))`],
    ['a file below a remembered folder', `${FS}const dir = projectSharedDir(1)\nconst file = join(dir, 'a')\nreadFileSync(file)`],
    ['a file of a checkout that was handed in', `${FS}function read(checkoutDir) { return readFileSync(\`\${checkoutDir}/a\`) }`],
    ['a program on the checkout', `execa('git', ['-C', sessionCheckoutDir(1), 'status'])`],
    ['a program in the checkout', `execa('git', ['status'], { cwd: rt.checkoutDir })`],
  ])('flags %s', (_, code) => {
    expect(problems(code)).toBe(1)
  })

  it.each([
    ['whether something exists', `${FS}existsSync(join(sessionCheckoutDir(1), '.git'))`],
    ['files of Knecht itself', `${FS}readFileSync(join(dataDir(), 'a'))`],
    ['a mount for Docker', `execa('docker', ['run', '-v', \`\${sessionCheckoutDir(1)}:/x\`])`],
    ['the module that stays inside', `import { readConfined } from '#server/utils/confined-fs'\nreadConfined(sessionCheckoutDir(1), 'a')`],
  ])('allows %s', (_, code) => {
    expect(problems(code)).toBe(0)
  })
})
