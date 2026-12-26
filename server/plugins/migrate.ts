import { migrateDatabase } from '#server/db/migrate'
import { assertSessionPassword } from '#server/utils/crypto'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin(() => {
  // Before the migration: it encrypts, and a key from the placeholder would be lost with it.
  assertSessionPassword()
  migrateDatabase()
})
