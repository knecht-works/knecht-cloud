import { SESSION_COOKIE } from './server/utils/cookies'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: ['@nuxt/ui', '@nuxt/eslint', 'nuxt-auth-utils', '@comark/nuxt'],

  imports: { autoImport: false },

  devtools: { enabled: false },

  app: {
    // Not the default /_nuxt/: previewed Nuxt projects ship their own /_nuxt/
    // assets through the per-session preview proxy (server/middleware/preview.ts),
    // and both Vite's dev middleware and Nitro's static handler claim the
    // dashboard's asset prefix before any server middleware runs. A shared
    // prefix would make the dashboard answer (404 / ENOENT) for preview assets.
    buildAssetsDir: '/_knecht/',
    head: {
      link: [
        { rel: 'icon', type: 'image/png', href: '/favicon/favicon-96x96.png', sizes: '96x96' },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon/favicon.svg' },
        { rel: 'shortcut icon', href: '/favicon/favicon.ico' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/favicon/apple-touch-icon.png' },
        { rel: 'manifest', href: '/favicon/site.webmanifest' },
      ],
    },
  },

  css: ['~/assets/css/main.css'],

  // The product ships in a single dark theme, no toggle.
  colorMode: {
    preference: 'dark',
    fallback: 'dark',
  },

  // Scope the session cookie to a shared base domain so it is also sent to the
  // per-run preview subdomains (<runId>.preview.<base>), which the login-gated
  // preview proxy needs. Unset → host-only (plain localhost; previews then can't
  // be gated cross-subdomain). Locally use a domain that accepts subdomain
  // cookies, e.g. KNECHT_BASE_DOMAIN=lvh.me and open the app at lvh.me:3333.
  // NOTE: this is evaluated at BUILD time. The CI-built release image has no
  // KNECHT_BASE_DOMAIN, so production overrides it at runtime via
  // NUXT_SESSION_COOKIE_DOMAIN (docker-compose.yml derives it from .env).
  runtimeConfig: {
    session: {
      name: SESSION_COOKIE,
      // Overridden at runtime via NUXT_SESSION_PASSWORD; never bake a secret into the image.
      password: '',
      maxAge: 60 * 60 * 24 * 30,
      // h3 would otherwise prefer a session from a request header over the cookie that is checked.
      sessionHeader: false,
      cookie: {
        domain: process.env.KNECHT_BASE_DOMAIN || undefined,
        // http://lvh.me is NOT a secure context (unlike http://localhost), so a
        // Secure cookie would be dropped and login would loop. Off in dev; in
        // production (https) it stays on.
        secure: process.env.NODE_ENV === 'production',
      },
    },
  },

  // Inside the dev VM the repo is a macOS virtiofs share whose inotify
  // forwarding is unreliable: silently missed events leave the dev server on
  // stale code. scripts/vm-dev.sh sets KNECHT_DEV_POLLING; then ALL watchers
  // (Nuxt's chokidar, Vite's, and Nitro's, the one rebuilding server/) poll
  // instead of trusting inotify.
  watchers: {
    chokidar: {
      usePolling: !!process.env.KNECHT_DEV_POLLING,
    },
  },

  compatibilityDate: '2025-07-15',

  nitro: {
    imports: { autoImport: false },
    watchOptions: {
      usePolling: !!process.env.KNECHT_DEV_POLLING,
    },
    // With polling, Rollup re-arms its watch on every change via fs.unwatchFile,
    // which also drops Vite's poll on the same file: after one edit the app
    // would stay on a stale app.config.ts until a restart.
    rollupConfig: {
      watch: { exclude: ['**/app/app.config.ts'] },
    },
    // The session page's web terminal (server/api/sessions/[id]/terminal.ts).
    experimental: {
      websocket: true,
    },
    // The agent assets (knecht-git bridge CLI, opencode instruction
    // templates), bundled into the server build: plugins/agent-tools.ts
    // stages the CLI into the tools dir, actions/ai.ts seeds the per-run
    // opencode config from them.
    serverAssets: [{ baseName: 'sandbox', dir: '../sandbox' }],
  },

  vite: {
    server: {
      // The dev server otherwise rejects non-localhost hosts. Allow the base
      // domain and all its subdomains (incl. <runId>.preview.<base>) so the
      // preview origins work in dev. `.example.com` matches example.com + subs.
      // knecht-dev.knecht.works is the `npm run dev:tunnel` host that webhooks arrive on.
      // knecht-bridge is the sandbox-to-Knecht bridge host used by knecht-git and knecht-preview.
      allowedHosts: ['knecht-bridge', 'knecht-dev.knecht.works', ...(process.env.KNECHT_BASE_DOMAIN ? [`.${process.env.KNECHT_BASE_DOMAIN}`] : [])],
      watch: {
        usePolling: !!process.env.KNECHT_DEV_POLLING,
        interval: 1000,
      },
    },
    optimizeDeps: {
      include: [
        '@comark/vue',
        '@xterm/addon-fit',
        '@xterm/xterm',
        'prism-code-editor',
        'prism-code-editor/commands',
        'prism-code-editor/languages/bash',
        'prism-code-editor/languages/clike',
        'prism-code-editor/match-brackets',
        'prism-code-editor/prism/languages/bash',
        'prism-code-editor/prism/languages/javascript',
        'prism-code-editor/utils',
      ],
    },
  },

  hooks: {
    'pages:extend'(pages) {
      if (process.env.NODE_ENV === 'production') {
        for (let i = pages.length - 1; i >= 0; i--) {
          if (pages[i]!.path.startsWith('/kitchen-sink')) pages.splice(i, 1)
        }
      }
    },
  },

  eslint: {
    config: {
      stylistic: true,
    },
  },

  // Names from logos and simple-icons are all literal, so the scan finds them. CodeIcon builds vscode-icons names at runtime.
  icon: {
    serverBundle: { collections: ['lucide', 'vscode-icons'] },
    clientBundle: {
      scan: {
        globInclude: ['app/**/*.{vue,ts}', 'shared/**/*.ts'],
        globExclude: ['node_modules'],
      },
    },
  },
})
