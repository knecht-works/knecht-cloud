import { describe, expect, it } from 'vitest'
import { envVarsToText, parseEnvText } from '#shared/utils/env'

const value = (line: string) => parseEnvText(line)[0]?.value

describe('parseEnvText', () => {
  it('drops a comment after an unquoted value, as docker compose does', () => {
    expect(value('CRAFT_ENVIRONMENT=dev   # dev, staging or production')).toBe('dev')
    expect(value('EMPTY= # nothing yet')).toBe('')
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

  it('reads a line a shell would source', () => {
    expect(parseEnvText('export APP_ENV=dev\r\n  export  APP_NAME="My App"\r\n')).toEqual([
      { key: 'APP_ENV', value: 'dev' },
      { key: 'APP_NAME', value: 'My App' },
    ])
  })

  it('unescapes quotes inside double quotes', () => {
    expect(value('JSON="{\\"a\\": \\"b\\"}" # auth')).toBe('{"a": "b"}')
  })

  const pem = '-----BEGIN KEY-----\nMIIB+abc\nAbCd==\n-----END KEY-----'

  it('keeps a quoted value whole that spans several lines, and what follows it', () => {
    expect(parseEnvText(`KEY="${pem}"\nNEXT=1`)).toEqual([{ key: 'KEY', value: pem }, { key: 'NEXT', value: '1' }])
    expect(parseEnvText(envVarsToText([{ key: 'KEY', value: pem }, { key: 'BOTH', value: 'a "b" \'c\' #d' }])))
      .toEqual([{ key: 'KEY', value: pem }, { key: 'BOTH', value: 'a "b" \'c\' #d' }])
  })

  it.each([
    ['a service account', '{\n  "type": "service_account",\n  "note": "it\'s mine"\n}'],
    ['quotes that are escaped already', '{\n  "note": "it\'s \\"mine\\""\n}'],
    ['a quote at the end of a line', 'say "\nit\'s"\nover'],
  ])('keeps %s with both kinds of quotes whole', (_, credentials) => {
    const vars = [{ key: 'CREDENTIALS', value: credentials }, { key: 'APP_ENV', value: 'dev' }]
    expect(parseEnvText(envVarsToText(vars))).toEqual(vars)
  })

  it('does not let a quote that never closes swallow the variables below it', () => {
    expect(parseEnvText('HALF="oops\nNEXT="x"\nLAST=1')).toEqual([
      { key: 'HALF', value: '"oops' },
      { key: 'NEXT', value: 'x' },
      { key: 'LAST', value: '1' },
    ])
  })
})
