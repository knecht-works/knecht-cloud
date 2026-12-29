import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { listConfined, mkdirConfined, readConfined, removeConfined, writeConfined } from '#server/utils/confined-fs'

let root: string
let outside: string
const read = (path: string) => readConfined(root, path)?.toString() ?? null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'knecht-root-'))
  outside = mkdtempSync(join(tmpdir(), 'knecht-outside-'))
  writeFileSync(join(outside, 'other'), 'other')
})

describe('confined file access', () => {
  it('writes, reads, lists and removes nested files', () => {
    writeConfined(root, '.ddev/mysql/a.cnf', 'one')
    writeConfined(root, '.ddev/mysql/a.cnf', '2')
    expect(read('.ddev/mysql/a.cnf')).toBe('2')
    expect(listConfined(root, '.ddev')).toEqual([{ name: 'mysql', isDirectory: true, isFile: false }])
    removeConfined(root, '.ddev/mysql/a.cnf')
    removeConfined(root, 'nope/a')
    expect(read('.ddev/mysql/a.cnf')).toBeNull()
    expect(readdirSync(root)).toEqual(['.ddev'])
  })

  it('works through links that stay inside', () => {
    mkdirSync(join(root, 'config/ddev'), { recursive: true })
    symlinkSync('config/ddev', join(root, '.ddev'))
    writeConfined(root, '.ddev/web-build/Dockerfile', 'mine')
    symlinkSync('config/ddev/web-build/Dockerfile', join(root, 'inside'))
    expect(readFileSync(join(root, 'config/ddev/web-build/Dockerfile'), 'utf8')).toBe('mine')
    expect(read('inside')).toBe('mine')
  })

  it('finds nothing behind a link that leads out', () => {
    symlinkSync(join(outside, 'other'), join(root, 'file'))
    symlinkSync(outside, join(root, 'dir'))
    expect(read('file')).toBeNull()
    expect(read('dir/other')).toBeNull()
    expect(read('../other')).toBeNull()
    expect(listConfined(root, 'dir')).toEqual([])
  })

  it('changes nothing outside', () => {
    symlinkSync(join(outside, 'other'), join(root, 'config.yaml'))
    writeConfined(root, 'config.yaml', 'mine')
    expect(read('config.yaml')).toBe('mine')

    mkdirSync(join(root, 'uploads'))
    symlinkSync(outside, join(root, 'uploads', 'up'))
    expect(() => mkdirConfined(root, 'uploads/up/new')).toThrow('uploads/up/new is not a folder inside of')
    expect(() => writeConfined(root, 'uploads/up/new', '')).toThrow('uploads/up is not a folder inside of')
    expect(() => mkdirConfined(root, '../x')).toThrow('leaves')
    removeConfined(root, 'uploads/up/other')
    expect(readdirSync(outside)).toEqual(['other'])
    expect(readFileSync(join(outside, 'other'), 'utf8')).toBe('other')
  })

  it('never waits for a file that is none, or reads one without an end', () => {
    execFileSync('mkfifo', [join(root, 'pipe')])
    expect(() => read('pipe')).toThrow('pipe is not a regular file')
    writeFileSync(join(root, 'big'), 'x'.repeat(11))
    expect(() => readConfined(root, 'big', 10)).toThrow('big is larger than 10 bytes')
  })
})
