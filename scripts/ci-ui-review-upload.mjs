// Uploads media referenced in <out>/summary.md to Cloudflare R2 and writes <out>/comment.md
// with rewritten public URLs. Uses the AWS CLI (preinstalled on GitHub-hosted Linux runners).
// Usage: node scripts/ci-ui-review-upload.mjs [--dry-run]
// Env: UI_REVIEW_OUT, R2_BUCKET, R2_ENDPOINT, R2_PUBLIC_URL, R2_PREFIX,
//      AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve } from 'node:path'

const dryRun = process.argv.includes('--dry-run')
const outDir = resolve(process.env.UI_REVIEW_OUT || '.ui-review')
const summaryPath = resolve(outDir, 'summary.md')
if (!existsSync(summaryPath)) {
  console.error(`summary.md not found in ${outDir}`)
  process.exit(1)
}

// Secrets pasted into the GitHub form often keep a trailing newline.
const bucket = (process.env.R2_BUCKET || '').trim()
const endpoint = (process.env.R2_ENDPOINT || '').trim()
const publicUrl = (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '')
const awsEnv = {
  ...process.env,
  AWS_ACCESS_KEY_ID: (process.env.AWS_ACCESS_KEY_ID || '').trim(),
  AWS_SECRET_ACCESS_KEY: (process.env.AWS_SECRET_ACCESS_KEY || '').trim(),
}
const prefix = (process.env.R2_PREFIX || 'ui-review').replace(/^\/+|\/+$/g, '')

if (!dryRun && (!bucket || !endpoint || !publicUrl)) {
  console.error('R2_BUCKET, R2_ENDPOINT and R2_PUBLIC_URL are required')
  process.exit(1)
}

const contentTypes = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
}

const uploaded = new Map()
const realOutDir = realpathSync(outDir)
const summary = readFileSync(summaryPath, 'utf8')

const rewritten = summary.replace(/(!?\[[^\]]*\]\()([^)\s]+)([^)]*\))/g, (full, open, target, rest) => {
  if (/^(?:https?:|mailto:|#|\/)/i.test(target)) return full
  const abs = resolve(outDir, target)
  const rel = relative(outDir, abs).replace(/\\/g, '/')
  if (!rel || rel.startsWith('..') || !existsSync(abs)) return full
  // The review agent writes this folder, so a symlink in it must not publish a file from elsewhere on the runner.
  const real = realpathSync(abs)
  const realRel = relative(realOutDir, real)
  if (realRel.startsWith('..') || isAbsolute(realRel) || !statSync(real).isFile()) return full

  let url = uploaded.get(rel)
  if (!url) {
    const key = `${prefix}/${rel}`
    if (!dryRun) {
      const args = ['s3', 'cp', '--only-show-errors', '--endpoint-url', endpoint, '--cache-control', 'public, max-age=2592000']
      const type = contentTypes[extname(abs).toLowerCase()]
      if (type) args.push('--content-type', type)
      args.push(real, `s3://${bucket}/${key}`)
      execFileSync('aws', args, { stdio: 'inherit', env: awsEnv })
    }
    url = `${publicUrl || 'https://r2.example'}/${key.split('/').map(encodeURIComponent).join('/')}`
    uploaded.set(rel, url)
  }
  return `${open}${url}${rest}`
})

writeFileSync(resolve(outDir, 'comment.md'), rewritten)
console.log(`${dryRun ? '[dry-run] ' : ''}uploaded ${uploaded.size} files and wrote ${resolve(outDir, 'comment.md')}`)
