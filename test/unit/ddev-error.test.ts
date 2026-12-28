import { describe, expect, it } from 'vitest'
import { ddevErrorLine } from '#server/utils/ddev-error'

describe('ddevErrorLine', () => {
  it('names the reason of a failed start, not the build output after it', () => {
    const stderr = 'Failed to start knecht-run-1: docker-compose build failed: target web: exit code: 1\nstdout=\'\', stderr=\'#1 [web] RUN false\n#1 ERROR: process did not complete\n\', stderr=\'\''
    expect(ddevErrorLine(stderr)).toBe('Failed to start knecht-run-1: docker-compose build failed: target web: exit code: 1')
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
    'ERROR: ASCII \'\\0\' appeared in the statement, but this is not allowed unless option --binary-mode is enabled and mysql is run in non-interactive mode.',
    'psql:/tmp/db.sql:12: ERROR:  syntax error at or near "ENGINE"',
  ])('names a client error that carries no error number: %s', (line) => {
    const stderr = `${line}\nError: failed to import database 'db' for knecht-base-2-x: failed to import database: exit status 1\nUsage:\n  ddev import-db [project] [flags]`
    expect(ddevErrorLine(stderr)).toBe(line)
  })

  it.each([
    ['ERROR at line 1: Unknown command \'\\-\'.', 'stdout: \nstderr: ERROR at line 1: Unknown command \'\\-\'.\n'],
    ['ERROR:  syntax error at or near "`"', 'stdout: DROP DATABASE\nCREATE DATABASE\nGRANT\n\nstderr: ERROR:  syntax error at or near "`"\nLINE 1: DROP TABLE IF EXISTS `entries`;\n                             ^\n'],
  ])('names a client error on the first line of the output ddev labels: %s', (line, output) => {
    const stderr = `Error: failed to import database 'db' for knecht-base-2-x: failed to import database: exit status 1\n${output}\nUsage:\n  ddev import-db [project] [flags]`
    expect(ddevErrorLine(stderr)).toBe(line)
  })
})
