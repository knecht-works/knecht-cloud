import { defineConfig } from 'vite'
import typo3 from 'vite-plugin-typo3'

// vite-plugin-typo3 collects the entrypoints of every installed extension
// (packages/knecht_site/Configuration/ViteEntrypoints.json), builds them into
// public/_assets/vite/ with a manifest, and praetorius/vite-asset-collector
// renders the matching tags via <vite:asset> in the Fluid template.
export default defineConfig({
  plugins: [typo3()],
  server: {
    // DDEV: Vite runs inside the web container and is exposed via
    // web_extra_exposed_ports (https://test-typo3.ddev.site:5173).
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    cors: {
      origin: /https?:\/\/([A-Za-z0-9\-\.]+)?(localhost|\.local|\.test|\.site)(?::\d+)?$/,
    },
  },
})
