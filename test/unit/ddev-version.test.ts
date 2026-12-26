import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('the version lists were compared with the ddev release the image installs', () => {
  const installed = /^ARG DDEV_VERSION=(.+)$/m.exec(readFileSync('Dockerfile', 'utf8'))?.[1]
  expect(
    installed,
    'Compare the PHP, Node and database versions in shared/utils/env-spec.ts with pkg/nodeps of this ddev release, then set it here',
  ).toBe('1.25.6')
})
