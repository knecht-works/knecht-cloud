import { INTEGRATIONS } from '#server/integrations'
import { defineEventHandler } from 'h3'

export default defineEventHandler(() => INTEGRATIONS.map(i => ({
  id: i.id,
  name: i.name,
  connected: i.isConnected(),
  receivesEvents: i.receivesEvents(),
  accountName: i.connection?.store.status().accountName ?? null,
  link: i.link ? { label: i.link.label } : null,
  triggerForm: i.trigger?.form ?? null,
  connectionForm: i.connection?.form ?? null,
})))
