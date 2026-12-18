// Sends recorded GitHub deliveries (test/fixtures/webhooks/github) to a running dev instance,
// signed like GitHub signs them. The instance needs a project for the fixture's repository.
// Usage: node scripts/replay-webhook.mjs <fixture.json>... [--url http://lvh.me:3333]
import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile('.env')

const args = process.argv.slice(2)
const urlAt = args.indexOf('--url')
const baseUrl = urlAt >= 0 ? args.splice(urlAt, 2)[1] : (process.env.KNECHT_BASE_URL || 'http://lvh.me:3333')
const secret = process.env.KNECHT_TEST_GITHUB_APP_WEBHOOK_SECRET

if (!args.length) {
  console.error('Usage: node scripts/replay-webhook.mjs <fixture.json>... [--url <base url>]')
  process.exit(1)
}
if (!secret) {
  console.error('Set KNECHT_TEST_GITHUB_APP_WEBHOOK_SECRET, the same value the instance uses')
  process.exit(1)
}

let failed = false
for (const file of args) {
  const { headers, body } = JSON.parse(readFileSync(file, 'utf8'))
  const raw = JSON.stringify(body)
  const res = await fetch(new URL('/api/github/webhook', baseUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': headers['x-github-event'],
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
    },
    body: raw,
  })
  console.log(`${file}: ${res.status} ${await res.text()}`)
  if (!res.ok) failed = true
}
process.exit(failed ? 1 : 0)
