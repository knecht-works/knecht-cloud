import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createError, getHeader, readRawBody, type H3Event } from 'h3'
import type { Integration } from '#server/integrations'
import { onDefaultBranchPush } from '#server/utils/security'
import { integrationRole, isTrackerId } from '#shared/utils/integrations'
import { stopEnv } from '#server/daemon/envs'
import { handleMention } from '#server/utils/mentions'
import { sessionHasActiveWork, syncObjectStatus } from '#server/utils/sessions'
import { fireTrigger } from '#server/utils/triggers'
import { listActiveTriggers } from '#server/stores/triggers'
import { findObjectSession, getSessionRow } from '#server/stores/sessions'
import { ticketChanged } from '#server/utils/object-freshness'
import { dataDir } from '#server/utils/storage'

// No session gate: the integration authenticates the delivery with its signature over the raw body.
export async function handleWebhook(integration: Integration, event: H3Event) {
  if (!integration.isConfigured()) {
    throw createError({ statusCode: 404, statusMessage: `${integration.id} webhook not configured` })
  }

  const raw = (await readRawBody(event, 'utf8')) ?? ''
  const header = (name: string) => getHeader(event, name)
  const record = integration.connection?.store.recordDelivery ?? (() => {})
  if (!raw.trim()) {
    record({ ok: false, reason: 'empty-body' })
    throw createError({ statusCode: 400, statusMessage: 'Empty body' })
  }
  if (!integration.webhook.verify(raw, header)) {
    record({ ok: false, reason: 'signature' })
    throw createError({ statusCode: 401, statusMessage: 'Invalid signature' })
  }

  if (process.env.KNECHT_DUMP_WEBHOOKS === '1') dumpDelivery(integration.id, raw, header)

  const delivery = await integration.webhook.parse(raw, header)
  if (!delivery) {
    record({ ok: false, reason: 'no-project' })
    console.log(`${integration.id} webhook: no matching project`)
    return { ok: true, skipped: 'no matching project' }
  }
  record({ ok: true, summary: delivery.summary })
  const { project } = delivery
  const changed = delivery.object && !delivery.comment?.fromSelf && findObjectSession(project.id, delivery.object)
  if (changed) ticketChanged(changed.id)

  let outcome: string | undefined
  if (delivery.comment) {
    outcome = await handleMention(integration, project, delivery.comment)
    console.log(`${integration.id} webhook: ${delivery.summary} from ${project.fullName} → ${outcome}`)
  }

  if (delivery.pushed && delivery.pushed === project.defaultBranch) onDefaultBranchPush(project)

  const synced = delivery.statusChange && syncObjectStatus(project.id, delivery.statusChange.object, delivery.statusChange.status)

  const runIds: number[] = []
  if (delivery.event) {
    const candidates = listActiveTriggers(integrationRole(integration.id), isTrackerId(integration.id) ? integration.id : null)
    for (const trigger of candidates) {
      if (!trigger.projectIds.includes(project.id)) continue
      const match = await integration.webhook.match(trigger, delivery)
      if (!match) continue
      runIds.push(...fireTrigger(trigger, {
        integration: integration.id,
        projectIds: [project.id],
        branch: match.branch,
        base: match.base,
        inputs: match.inputs,
        object: match.object,
        version: match.version,
        actor: match.actor,
        existingSessionOnly: match.existingSessionOnly,
      }))
    }
    console.log(`${integration.id} webhook: ${delivery.summary} from ${project.fullName} → ${runIds.length ? `run(s) ${runIds.join(', ')}` : 'no trigger matched'}`)
  }

  // After the triggers: a run the closing itself started keeps the environment.
  // Only when the whole session closed: an open PR of the same work still needs its preview.
  if (synced && synced.status === 'closed') {
    const session = getSessionRow(synced.id)
    if (session?.envState === 'up' && !sessionHasActiveWork(session.id)) {
      void stopEnv(session.id).catch(e => console.error(`[envs] stopping the env of closed session ${session.id} failed:`, e))
    }
  }

  return { ok: true, ...(outcome ? { outcome } : {}), runIds }
}

// Dev aid: raw body plus the headers `parse` reads, so a dump can be replayed as a test fixture.
function dumpDelivery(source: string, raw: string, header: (name: string) => string | undefined) {
  const dir = join(dataDir(), 'webhooks')
  mkdirSync(dir, { recursive: true })
  const event = header('x-github-event') || header('x-plane-event') || 'event'
  const headers = Object.fromEntries(['x-github-event', 'x-plane-event'].map(h => [h, header(h)]).filter(([, v]) => v))
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  writeFileSync(`${dir}/${source}-${event}-${stamp}.json`, JSON.stringify({ headers, body: JSON.parse(raw) }, null, 2))
}
