import { describe, expect, it } from 'vitest'
import { ddevErrorLine } from '#server/utils/ddev-error'

describe('ddevErrorLine', () => {
  it('takes the error ddev printed before its usage text', () => {
    expect(ddevErrorLine('Error: boom\nUsage:\n  ddev start [flags]\n\nFlags:\n  -y, --yes   skip prompts')).toBe('boom')
  })

  it('names the statement the database rejected in a failed import', () => {
    const stderr = [
      '--------------',
      'INSERT INTO t VALUES (1',
      '--------------',
      '',
      'ERROR 1064 (42000) at line 2: You have an error in your SQL syntax',
      `Error: failed to import database 'db' for knecht-base-2-x: failed to import database: exit status 1`,
      'Usage:',
      '  ddev import-db [project] [flags]',
    ].join('\n')
    expect(ddevErrorLine(stderr)).toBe('ERROR 1064 (42000) at line 2: You have an error in your SQL syntax')
  })

  it.each([
    'ERROR at line 1: Unknown command \'\\-\'.',
    'ERROR: ASCII \'\\0\' appeared in the statement, but this is not allowed unless option --binary-mode is enabled',
    'psql:<stdin>:12: ERROR:  relation "users" already exists',
  ])('names a client error without an error number: %s', (line) => {
    const stderr = [
      line,
      `Error: failed to import database 'db' for knecht-base-2-x: failed to import database: exit status 1`,
      'Usage:',
      '  ddev import-db [project] [flags]',
    ].join('\n')
    expect(ddevErrorLine(stderr)).toBe(line)
  })
})
