import { describe, expect, it } from 'vitest'
import { isPreviewHost, isWebUrl, parsePreviewHost } from '#shared/utils/preview-host'

describe('preview host scheme', () => {
  it('does not mistake dashboard or project hosts for preview hosts', () => {
    expect(isPreviewHost('knecht.example.com')).toBe(false)
    expect(isPreviewHost('preview.example.com')).toBe(false)
    expect(parsePreviewHost('demo.ddev.site')).toBeNull()
  })
})

describe('isWebUrl', () => {
  it('accepts only http and https addresses from a framed preview', () => {
    expect(isWebUrl('https://5.preview.knecht.test/about')).toBe(true)
    expect(isWebUrl('http://5.preview.lvh.me:3333/')).toBe(true)
    expect(isWebUrl('javascript:alert(document.domain)')).toBe(false)
    expect(isWebUrl('JaVaScRiPt:alert(1)')).toBe(false)
    expect(isWebUrl(' javascript:alert(1)')).toBe(false)
    expect(isWebUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isWebUrl('/relative')).toBe(false)
  })
})
