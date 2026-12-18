import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'

const access = vi.hoisted(() => ({ owner: true }))
vi.mock('#server/utils/owner', async () => {
  const { createError } = await import('h3')
  return {
    requireOwner: async () => {
      if (!access.owner) throw createError({ statusCode: 403, statusMessage: 'Only an owner can do this.' })
    },
  }
})

vi.mock('#server/utils/ai-key', () => ({ assertAiKeyAccepted: async () => {} }))

const { getSettings, updateSettings, capacityLimits } = await import('#server/utils/settings')
const { autoCapacity, hostMemoryMb } = await import('#server/utils/capacity')

const patch = (await import('#server/api/settings.patch')).default
const send = (body: object) => callRoute(patch, { method: 'PATCH', body })

describe('PATCH /api/settings', () => {
  it('lets only an owner change the provider connection and instance settings', async () => {
    const changes = [
      { aiProvider: 'anthropic' }, { aiRegion: 'eu' }, { aiKey: 'sk-new' }, { aiModel: 'claude-opus-5-5' }, { aiSubtaskModel: null },
      { idleStopMinutes: 10 }, { previewRetentionDays: 1 }, { archiveRetentionDays: 1 }, { maxConcurrentRuns: 1 }, { maxRunningPreviews: 1 },
      { previewAccess: 'public' }, { shareLinkHours: 1 },
      { sshTarget: 'knecht@example.com' }, { autoUpdateCron: '0 3 * * *' }, { autoUpdateTimezone: 'Europe/Vienna' },
    ]
    access.owner = false
    for (const body of changes) expect((await send(body)).status).toBe(403)
    access.owner = true
  })

  it('drops the key and models on a provider switch unless the patch brings a key', async () => {
    updateSettings({ aiProvider: 'opencode', aiKeyEnc: 'old-key', aiModel: 'claude-opus-5-5', aiSubtaskModel: 'claude-sonnet-5' })
    expect((await send({ aiProvider: 'anthropic' })).status).toBe(200)
    expect(getSettings()).toMatchObject({ aiProvider: 'anthropic', aiKeyEnc: null, aiModel: null, aiSubtaskModel: null })
    expect((await send({ aiProvider: 'openai', aiKey: 'sk-new' })).json).toMatchObject({ aiProvider: 'openai', aiKeyConfigured: true })
  })

  it('takes a limit on runs and previews, and null puts it back to the automatic one', async () => {
    const set = await send({ maxConcurrentRuns: 3, maxRunningPreviews: 4 })
    expect(set.json).toMatchObject({ maxConcurrentRuns: 3, maxRunningPreviews: 4 })
    expect(capacityLimits()).toEqual({ maxConcurrentRuns: 3, maxRunningPreviews: 4 })

    const auto = await send({ maxConcurrentRuns: null, maxRunningPreviews: null })
    expect(auto.json).toMatchObject({ maxConcurrentRuns: null, maxRunningPreviews: null })
    expect(capacityLimits()).toEqual(autoCapacity(hostMemoryMb()))
    expect((auto.json as { capacityAuto: unknown }).capacityAuto).toEqual(autoCapacity(hostMemoryMb()))

    const runsOnly = await send({ maxConcurrentRuns: 1 })
    expect(capacityLimits()).toEqual(autoCapacity(hostMemoryMb(), 1))
    expect((runsOnly.json as { capacityAuto: unknown }).capacityAuto).toEqual({
      maxConcurrentRuns: autoCapacity(hostMemoryMb()).maxConcurrentRuns,
      maxRunningPreviews: autoCapacity(hostMemoryMb(), 1).maxRunningPreviews,
    })

    expect((await send({ maxRunningPreviews: 0 })).status).toBe(400)
  })

  it('saves valid auto-update timezones and rejects unknown ones', async () => {
    expect((await send({ autoUpdateTimezone: 'Mars/Olympus' })).status).toBe(400)
    const ok = await send({ autoUpdateCron: '0 1 * * *', autoUpdateTimezone: 'Europe/Vienna' })
    expect(ok.status).toBe(200)
    expect(ok.json).toMatchObject({ autoUpdateCron: '0 1 * * *', autoUpdateTimezone: 'Europe/Vienna' })
  })
})
