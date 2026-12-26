import type * as nitro from '#build/types/nitro-imports'

// Typed API routes pull server files into the app typecheck, whose #imports has no server utils.
declare module '#imports' {
  export const getUserSession: typeof nitro.getUserSession
  export const replaceUserSession: typeof nitro.replaceUserSession
  export const hashPassword: typeof nitro.hashPassword
  export const verifyPassword: typeof nitro.verifyPassword
}
