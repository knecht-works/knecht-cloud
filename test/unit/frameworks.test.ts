import { describe, expect, it } from 'vitest'
import { frameworkUrlMode } from '#shared/utils/frameworks'

describe('frameworkUrlMode', () => {
  it('starts a CMS that keeps its base URL in the database in rewrite mode, everything else and an undetected framework in env mode', () => {
    expect(frameworkUrlMode('wordpress')).toBe('rewrite')
    for (const id of ['craftcms', 'something-else', null, undefined]) expect(frameworkUrlMode(id)).toBe('env')
  })
})
