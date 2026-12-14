import { getSettingsRow, updateSettingsRow } from '#server/stores/settings'
import { keyPreview } from '#shared/utils/key-preview'
import { decrypt } from '#server/utils/crypto'
import { defaultSshTarget } from '#server/utils/ssh'
import { settingsPreset } from '#server/utils/settings-preset'
import { autoCapacity, type Capacity, hostMemoryMb } from '#server/utils/capacity'
import type { Settings } from '#server/db/schema'

export function getSettings(): Settings {
  return { ...getSettingsRow(), ...settingsPreset().overrides }
}

export function capacityLimits(): Capacity {
  const { maxConcurrentRuns, maxRunningPreviews } = getSettings()
  const auto = autoCapacity(hostMemoryMb(), maxConcurrentRuns ?? undefined)
  return {
    maxConcurrentRuns: Math.max(1, auto.maxConcurrentRuns),
    maxRunningPreviews: Math.max(1, maxRunningPreviews ?? auto.maxRunningPreviews),
  }
}

export type SettingsPatch = Partial<Omit<Settings, 'id'>>
export function updateSettings(patch: SettingsPatch): Settings {
  updateSettingsRow(patch)
  return getSettings()
}

// Every settings response goes through this: a new secret column gets its redaction here.
export function publicSettings(settings: Settings) {
  const { aiKeyEnc, agentInstructions: _, ...rest } = settings
  return {
    ...rest,
    aiKeyConfigured: !!aiKeyEnc,
    aiKeyPreview: aiKeyEnc ? encKeyPreview(aiKeyEnc) : undefined,
    sshTargetDefault: defaultSshTarget(),
    capacityAuto: {
      maxConcurrentRuns: autoCapacity(hostMemoryMb()).maxConcurrentRuns,
      maxRunningPreviews: autoCapacity(hostMemoryMb(), settings.maxConcurrentRuns ?? undefined).maxRunningPreviews,
    },
    presetKeys: settingsPreset().keys,
  }
}

export function encKeyPreview(enc: string): string | undefined {
  try {
    return keyPreview(decrypt(enc))
  }
  catch {
    return undefined
  }
}
