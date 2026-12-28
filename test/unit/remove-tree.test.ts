import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeFile, removeTree, replaceFile } from '#server/utils/storage'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'knecht remove-tree '))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function tree(name: string): string {
  const dir = join(root, name)
  mkdirSync(join(dir, 'sub'), { recursive: true })
  writeFileSync(join(dir, 'sub', 'file'), 'x')
  return dir
}

describe('removeTree', () => {
  it.each(['-rf', 'with space', '$(touch planted)', '*'])('removes only the folder named %s', async (name) => {
    const other = tree('other')
    const dir = tree(name)
    await removeTree(dir)
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(join(other, 'sub', 'file'))).toBe(true)
  })

  it('is fine with a folder that does not exist', async () => {
    await expect(removeTree(join(root, 'missing'))).resolves.toBeUndefined()
  })

  it('removes links, never what they point to', async () => {
    const target = tree('target')
    const dir = tree('linked')
    symlinkSync(target, join(dir, 'link'))
    await removeTree(dir)
    expect(existsSync(dir)).toBe(false)
    expect(readFileSync(join(target, 'sub', 'file'), 'utf8')).toBe('x')
  })

  it('removes write-protected folders, and leaves the ones they link to as they are', async () => {
    const target = tree('target')
    chmodSync(join(target, 'sub'), 0o555)
    const dir = tree('drupal')
    const settings = join(dir, 'web', 'sites', 'default')
    mkdirSync(join(settings, 'closed'), { recursive: true })
    writeFileSync(join(settings, 'closed', 'file'), 'x')
    writeFileSync(join(settings, 'settings.php'), 'x', { mode: 0o444 })
    symlinkSync(join(target, 'sub'), join(settings, 'link'))
    chmodSync(join(settings, 'closed'), 0o000)
    chmodSync(settings, 0o555)
    try {
      await removeTree(dir)
      expect(existsSync(dir)).toBe(false)
      expect(statSync(join(target, 'sub')).mode & 0o777).toBe(0o555)
      expect(readdirSync(join(target, 'sub'))).toEqual(['file'])
    }
    finally {
      chmodSync(join(target, 'sub'), 0o755)
    }
  })

  it.skipIf(process.getuid?.() === 0)('rejects with one line when the folder cannot be removed', async () => {
    const parent = tree('parent')
    chmodSync(parent, 0o555)
    try {
      await expect(removeTree(join(parent, 'sub'))).rejects.toThrow(/^rm: .*sub.*$/)
    }
    finally {
      chmodSync(parent, 0o755)
    }
  })
})

describe('removing and replacing one file', () => {
  const file = (name: string, text: string) => {
    writeFileSync(join(root, name), text)
    return join(root, name)
  }
  const left = () => readdirSync(root)

  it('frees the name at once, so a new file can take it', () => {
    const dump = file('dump.sql', 'old')
    removeFile(dump)
    expect(existsSync(dump)).toBe(false)
    file('dump.sql', 'new')
    expect(left()).toEqual(['dump.sql'])
    expect(readFileSync(dump, 'utf8')).toBe('new')
  })

  it('puts the new file in place at once and leaves nothing of the old one', () => {
    const dump = file('dump.sql', 'old')
    replaceFile(file('upload', 'new'), dump)
    expect(readFileSync(dump, 'utf8')).toBe('new')
    expect(left()).toEqual(['dump.sql'])
  })

  it('works when there is nothing to remove or replace', () => {
    removeFile(join(root, 'missing'))
    replaceFile(file('upload', 'new'), join(root, 'dump.sql'))
    expect(left()).toEqual(['dump.sql'])
  })

  it('removes a file it may not read', () => {
    const dump = file('dump.sql', 'old')
    chmodSync(dump, 0o000)
    removeFile(dump)
    expect(left()).toEqual([])
  })

  it('keeps the old file when the new one is missing', () => {
    const dump = file('dump.sql', 'old')
    expect(() => replaceFile(join(root, 'missing'), dump)).toThrow(/ENOENT/)
    expect(left()).toEqual(['dump.sql'])
    expect(readFileSync(dump, 'utf8')).toBe('old')
  })
})
