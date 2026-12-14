import { refreshHostPressure } from '#server/daemon/host-pressure'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin(() => {
  setInterval(() => void refreshHostPressure().catch(() => {}), 15_000)
})
