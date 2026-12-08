import { defineNuxtRouteMiddleware, navigateTo, useUserSession } from '#imports'

// Every route requires a session except these; mirror of server/middleware/auth.ts.
const PUBLIC_ROUTES = ['/login', '/setup']

export default defineNuxtRouteMiddleware((to) => {
  if (import.meta.dev && to.path.startsWith('/kitchen-sink')) return

  const { loggedIn } = useUserSession()
  const isPublic = PUBLIC_ROUTES.includes(to.path) || to.path.startsWith('/join/') || to.path.startsWith('/reset/')

  if (!loggedIn.value && !isPublic) {
    return navigateTo({ path: '/login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } })
  }
  if (loggedIn.value && isPublic) {
    return navigateTo('/')
  }
})
