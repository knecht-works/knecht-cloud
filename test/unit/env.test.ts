import { describe, expect, it } from 'vitest'
import { envVarsToText, parseEnvText } from '#shared/utils/env'

const value = (line: string) => parseEnvText(line)[0]?.value

describe('parseEnvText', () => {
  it('skips comment lines and lines without a key', () => {
    expect(parseEnvText('# DB settings\nDB_HOST=db\n\nnot a variable\n=orphan')).toEqual([{ key: 'DB_HOST', value: 'db' }])
  })

  it('drops a comment after an unquoted value, as docker compose does', () => {
    expect(value('CRAFT_ENVIRONMENT=dev   # dev, staging or production')).toBe('dev')
    expect(value('EMPTY= # nothing yet')).toBe('')
    expect(value('A=x\t# after a tab')).toBe('x')
  })

  it('keeps a # without a space before it', () => {
    expect(value('DB_PASSWORD=abc#123')).toBe('abc#123')
    expect(value('COLOR=#ff0000')).toBe('#ff0000')
    expect(value('URL=https://x.dev/page#anchor')).toBe('https://x.dev/page#anchor')
  })

  it('keeps everything inside quotes and drops a comment after them', () => {
    expect(value('DB_PASSWORD="abc #123"')).toBe('abc #123')
    expect(value('DB_PASSWORD=\'abc #123\' # set by ops')).toBe('abc #123')
    expect(value('JSON={"a": "b"}')).toBe('{"a": "b"}')
  })

  it('shows a stored value so that saving the editor again keeps it', () => {
    const vars = [
      { key: 'PLAIN', value: 'abc#123' },
      { key: 'SPACED', value: 'abc #123' },
      { key: 'OLD', value: 'dev # note' },
      { key: 'QUOTED', value: '"x" # y' },
      { key: 'PADDED', value: ' a ' },
      { key: 'JSON', value: '{"a": "b"}' },
    ]
    const text = envVarsToText(vars)
    expect(text.split('\n')[0]).toBe('PLAIN=abc#123')
    expect(text.split('\n')[1]).toBe('SPACED="abc #123"')
    expect(text.split('\n')[5]).toBe('JSON={"a": "b"}')
    expect(parseEnvText(text)).toEqual(vars)
  })

  it('leaves a value alone whose quotes do not close it', () => {
    expect(value('HALF="unbalanced')).toBe('"unbalanced')
    expect(value('MIXED="a"b')).toBe('"a"b')
  })
})
