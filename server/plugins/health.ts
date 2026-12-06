import { defineNitroPlugin } from 'nitropack/runtime'
import { warmLifecycleData } from '#server/utils/health'

export default defineNitroPlugin(() => {
  warmLifecycleData()
})
