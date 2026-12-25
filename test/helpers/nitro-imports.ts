export { getUserSession, replaceUserSession } from '../../node_modules/nuxt-auth-utils/dist/runtime/server/utils/session.js'

// The session cookie is the real one, with the settings of the app, sealed with the password of test-env.ts.
Object.assign(globalThis, { defineNuxtConfig: <T>(config: T) => config })
// A variable, because the test type check does not know the globals of Nuxt.
const configFile: string = '../../nuxt.config.ts'
const { session } = (await import(configFile)).default.runtimeConfig
export const useRuntimeConfig = () => ({ session })

// Nitro provides these at runtime; a test that reaches one mocks #imports.
const unmocked = (name: string) => () => {
  throw new Error(`${name} comes from Nitro: vi.mock('#imports') in this test`)
}

export const hashPassword = unmocked('hashPassword')
export const verifyPassword = unmocked('verifyPassword')
export const useStorage = unmocked('useStorage')
export const defineNitroPlugin = <T>(plugin: T) => plugin
export const useNitroApp = () => ({ hooks: { hook: () => {} } })
