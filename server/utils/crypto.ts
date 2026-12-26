import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

// The key derives from NUXT_SESSION_PASSWORD. Rotating that password makes
// stored secrets unreadable; the fix is to enter them again.

// Published in .env.example: with it, anyone could forge a login and decrypt the database.
const PLACEHOLDER = 'change-me-to-a-random-string-at-least-32-chars'

const ALGO = 'aes-256-gcm'
const IV_LEN = 12
const TAG_LEN = 16

export function assertSessionPassword(): void {
  if (process.env.NUXT_SESSION_PASSWORD === PLACEHOLDER) {
    throw new Error('NUXT_SESSION_PASSWORD is still the placeholder from .env.example. Set it to a random string of at least 32 characters, for example with: openssl rand -hex 32')
  }
}

export function deriveKey(salt: string, info: string): Buffer {
  const password = process.env.NUXT_SESSION_PASSWORD
  if (!password) throw new Error('NUXT_SESSION_PASSWORD is not set, so Knecht can neither store nor read secrets')
  return Buffer.from(hkdfSync('sha256', password, salt, info, 32))
}

function key(): Buffer {
  return deriveKey('knecht-secret-store', 'aes-256-gcm')
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv(ALGO, key(), iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':')
}

export function decrypt(payload: string): string {
  const [ivB64, tagB64, ctB64] = payload.split(':')
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new Error('Malformed encrypted payload: expected iv:tag:ciphertext.')
  }
  const iv = Buffer.from(ivB64, 'base64')
  const tag = Buffer.from(tagB64, 'base64')
  if (iv.length !== IV_LEN || tag.length !== TAG_LEN) {
    throw new Error('Malformed encrypted payload: bad iv/tag length.')
  }
  const decipher = createDecipheriv(ALGO, key(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8')
}
