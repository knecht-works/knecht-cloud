import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { mkdirConfined, readConfined, writeConfined } from '#server/utils/confined-fs'

let root: string
let outside: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'knecht-root-'))
  outside = mkdtempSync(join(tmpdir(), 'knecht-outside-'))
  writeFileSync(join(outside, 'secret'), 'secret')
})

describe('confined file access', () => {
  it('writes and reads nested files', () => {
    writeConfined(root, '.ddev/mysql/a.cnf', 'one')
    writeConfined(root, '.ddev/mysql/a.cnf', '2')
    expect(readConfined(root, '.ddev/mysql/a.cnf')).toBe('2')
    expect(readConfined(root, 'nope/a')).toBeNull()
  })

  it('reads through a link inside, not through one that leads out', () => {
    writeFileSync(join(root, 'real'), 'here')
    symlinkSync('real', join(root, 'inside'))
    symlinkSync(join(outside, 'secret'), join(root, 'out'))
    symlinkSync(outside, join(root, 'dir'))
    expect(readConfined(root, 'inside')).toBe('here')
    expect(readConfined(root, 'out')).toBeNull()
    expect(readConfined(root, 'dir/secret')).toBeNull()
  })

  it('replaces a link where it writes a file, and leaves its target alone', () => {
    symlinkSync(join(outside, 'secret'), join(root, 'config.yaml'))
    writeConfined(root, 'config.yaml', 'mine')
    expect(readFileSync(join(outside, 'secret'), 'utf8')).toBe('secret')
    expect(readConfined(root, 'config.yaml')).toBe('mine')
  })

  it('creates nothing below a linked directory or outside of the root', () => {
    mkdirSync(join(root, 'uploads'))
    symlinkSync(outside, join(root, 'uploads', 'up'))
    expect(() => mkdirConfined(root, 'uploads/up/new')).toThrow('uploads/up is not a plain directory')
    expect(() => writeConfined(root, 'uploads/up/new', '')).toThrow('uploads/up is not a plain directory')
    expect(() => mkdirConfined(root, '../x')).toThrow()
    expect(readdirSync(outside)).toEqual(['secret'])
  })
})
