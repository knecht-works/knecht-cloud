import { tryParseJson } from '#server/utils/json'
import { linkedKeys, linkedProject } from '#server/stores/project-links'
import { verifySha256Signature } from '#server/utils/signature'
import type { SessionObject } from '#server/utils/sessions'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { integrationLabelsUrl, labelFilter, objectVersion, priorityFilter } from '#server/integrations/trigger-config'
import { matchTrackerEvent, trackerComment, trackerStatusChange, trackerTriggerForm, type TrackerChange, type TrackerDef, type TrackerIssue } from '#server/integrations/tracker'
import type { Integration, WebhookComment, WebhookDelivery } from '#server/integrations/types'
import { addPlaneComment, downloadPlaneAsset, downloadPlaneAttachment, forgetPlaneCache, getPlaneComment, getPlaneRelations, getPlaneWorkItemRaw, listPlaneAttachments, listPlaneLinks, listPlaneWorkItems, planeMyself, planeUserName, getPlaneWorkItem, getPlaneWorkItemByKey, listPlaneComments, listPlaneLabels, listPlaneMembers, listPlaneProjects, listPlaneStates, planeProjectById, planeProjectByIdentifier, planeWorkItemUrl, updatePlaneWorkItem, type PlaneLabel, type PlaneMember, type PlaneProject, type PlaneState, type PlaneWorkItem } from '#server/integrations/plane/api'
import { PLANE_CONNECTION_FORM, planeConnection, planeCredentials } from '#server/integrations/plane/credentials'
import { addressedTo, htmlMentionIds, htmlToMarkdown, markdownToHtml } from '#server/integrations/plane/html'
import { findObjectSession, sessionHasActiveWork } from '#server/stores/sessions'

export const PLANE_STATE_GROUPS = { backlog: 'Backlog', unstarted: 'Unstarted', started: 'Started', completed: 'Completed', cancelled: 'Cancelled' } as const

const PLANE_TRACKER: TrackerDef = {
  id: 'plane',
  name: 'Plane',
  noun: 'work item',
  status: {
    event: 'state',
    groupPrefix: 'group:',
    groupHeading: 'Group',
    groups: PLANE_STATE_GROUPS,
    closedGroups: ['completed', 'cancelled'],
    options: 'states',
  },
  filters: [
    labelFilter(integrationLabelsUrl('plane')),
    priorityFilter(),
  ],
}

export const planeTriggerForm = trackerTriggerForm(PLANE_TRACKER)

// Plane serialises empty fields as the string "None" in some deliveries.
function nil<T>(value: T | 'None' | null | undefined): T | undefined {
  return value === 'None' || value === null || value === undefined ? undefined : value
}

export interface PlaneRecord {
  id?: string
  name?: string
  sequence_id?: number
  project_id?: string
  state_id?: string | null
  priority?: string | null
  label_ids?: string[]
  assignee_ids?: string[]
  created_by_id?: string | null
  updated_by_id?: string | null
  updated_at?: string | null
  comment?: { id?: string, actor_id?: string }
}

export interface PlanePayload {
  event?: string
  entity_id?: string
  data?: PlaneRecord
  previous_attributes?: PlaneRecord
}

function planeObject(identifier: string, sequenceId: number, title: string | undefined): SessionObject {
  const key = `${identifier}-${sequenceId}`
  return { integration: 'plane', kind: 'issue', key, url: planeWorkItemUrl(key), title }
}

interface Located {
  planeProject: PlaneProject
  workItemId: string
}

// A comment delivery names the work item but not its project: probe the linked projects for it.
async function locate(record: PlaneRecord, workItemId: string | undefined): Promise<Located | null> {
  const projectId = nil(record.project_id)
  if (projectId) {
    const planeProject = await planeProjectById(projectId)
    return planeProject && workItemId ? { planeProject, workItemId } : null
  }
  if (!workItemId) return null
  for (const identifier of linkedKeys('plane')) {
    const planeProject = (await listPlaneProjects()).find(p => p.identifier === identifier)
    if (!planeProject) continue
    if (await getPlaneWorkItem(planeProject.id, workItemId).then(() => true, () => false)) return { planeProject, workItemId }
  }
  return null
}

async function parseComment(located: Located, object: SessionObject, record: PlaneRecord): Promise<WebhookComment | undefined> {
  const commentId = nil(record.comment?.id)
  if (!commentId) return undefined
  const [comment, members] = await Promise.all([getPlaneComment(located.planeProject.id, located.workItemId, commentId), listPlaneMembers(located.planeProject.id)])
  return {
    ...trackerComment({
      id: comment.id,
      author: { id: comment.actor ?? '', name: memberName(members, comment.actor) },
      body: htmlToMarkdown(comment.comment_html, members),
      object,
      selfId: planeCredentials()?.accountId,
      selfName: planeCredentials()?.accountName,
      mentionedIds: htmlMentionIds(comment.comment_html),
    }),
    thread: comment.parent ?? comment.id,
  }
}

interface PlaneLookups {
  states: PlaneState[]
  labels: PlaneLabel[]
  members: PlaneMember[]
}

async function planeLookups(projectId: string): Promise<PlaneLookups> {
  const [states, labels, members] = await Promise.all([listPlaneStates(projectId), listPlaneLabels(projectId), listPlaneMembers(projectId)])
  return { states, labels, members }
}

const memberName = (members: PlaneMember[], id: string | null | undefined) => members.find(m => m.id === id)?.displayName ?? ''

function planeIssue(object: SessionObject, item: PlaneWorkItem, { states, labels, members }: PlaneLookups): TrackerIssue {
  const state = states.find(s => s.id === item.state)
  return {
    object,
    body: htmlToMarkdown(item.description_html, members),
    status: { name: state?.name ?? '', group: state?.group ?? '' },
    author: memberName(members, item.created_by),
    assignees: (item.assignees ?? []).map(id => memberName(members, id)).filter(Boolean),
    labels: (item.labels ?? []).map(id => labels.find(l => l.id === id)?.name ?? '').filter(Boolean),
  }
}

// The delivery is newer than the fetched work item wherever it carries the field.
function deliveredItem(item: PlaneWorkItem, data: PlaneRecord): PlaneWorkItem {
  return {
    ...item,
    name: data.name ?? item.name,
    state: nil(data.state_id) ?? item.state,
    labels: data.label_ids ?? item.labels,
    assignees: data.assignee_ids ?? item.assignees,
    created_by: nil(data.created_by_id) ?? item.created_by,
  }
}

function planeChange(created: boolean, held: boolean, data: PlaneRecord, previous: PlaneRecord, issue: TrackerIssue, { states, labels }: PlaneLookups): TrackerChange {
  const accountId = planeCredentials()?.accountId
  const gained = (now: string[] | undefined, before: string[] | undefined) => before ? (now ?? []).filter(id => !before.includes(id)) : []
  return {
    created,
    issue,
    gainedLabels: gained(data.label_ids, previous.label_ids).map(id => labels.find(l => l.id === id)?.name ?? '').filter(Boolean),
    assignedToSelf: !!accountId && (data.assignee_ids ?? []).includes(accountId),
    // Plane does not name who made a change: Knecht gaining the work item while it works on it is Knecht taking it.
    gainedSelf: !held && !!accountId && gained(data.assignee_ids, previous.assignee_ids).includes(accountId),
    ...(previous.state_id !== undefined ? { previousStatus: { group: states.find(s => s.id === nil(previous.state_id))?.group ?? null } } : {}),
    filterValues: { priority: [nil(data.priority) ?? 'none'] },
    version: objectVersion(nil(data.updated_at)),
  }
}

const IMAGE_COMPONENT_RE = /<image-component\b[^>]*\ssrc="([0-9a-f-]{36})"/g

function pastedImageIds(htmls: (string | null | undefined)[]): string[] {
  return [...new Set(htmls.flatMap(html => [...(html ?? '').matchAll(IMAGE_COMPONENT_RE)].map(m => m[1]!)))]
}

const planeProjectOf = (object: SessionObject) => planeProjectByIdentifier(object.key.replace(/-\d+$/, ''))

function requireSelf(): string {
  const accountId = planeCredentials()?.accountId
  if (!accountId) throw new Error('the Plane connection does not know its own account: connect Plane again')
  return accountId
}

async function locateObject(object: SessionObject): Promise<Located & { item: PlaneWorkItem }> {
  const planeProject = await planeProjectOf(object)
  const item = await getPlaneWorkItemByKey(object.key)
  return { planeProject, workItemId: item.id, item }
}

export const plane: Integration = {
  id: 'plane',
  name: 'Plane',

  isConnected: () => !!planeCredentials(),
  receivesEvents: () => !!planeCredentials()?.webhookSecret,

  trigger: {
    form: planeTriggerForm,
    options: {
      labels: async identifier => (await listPlaneLabels((await planeProjectByIdentifier(identifier)).id)).map(l => l.name),
      states: async identifier => (await listPlaneStates((await planeProjectByIdentifier(identifier)).id)).map(s => s.name),
    },
  },

  connection: {
    form: PLANE_CONNECTION_FORM,
    store: planeConnection,
    verify: ({ siteUrl, workspaceSlug, apiKey }) => planeMyself({ siteUrl: siteUrl!, workspaceSlug: workspaceSlug!, apiKey: apiKey! }),
    onChange: forgetPlaneCache,
  },

  link: {
    label: 'Plane project',
    listTargets: async () => (await listPlaneProjects()).map(p => ({ key: p.identifier, name: p.name })),
  },

  webhook: {
    verify(raw, header) {
      const secret = planeCredentials()?.webhookSecret
      return !!secret && verifySha256Signature(raw, secret, header('x-plane-signature') ?? '', '')
    },

    async parse(raw, header) {
      const payload = (tryParseJson(raw) ?? {}) as PlanePayload
      const name = header('x-plane-event') || payload.event || ''
      const deleted = name === 'workitem.deleted'
      const record = (deleted ? payload.previous_attributes : payload.data) ?? {}
      const located = await locate(record, nil(record.id) ?? nil(payload.entity_id))
      const project = located ? linkedProject('plane', located.planeProject.identifier) : undefined
      if (!located || !project) return null

      const item = deleted ? undefined : await getPlaneWorkItem(located.planeProject.id, located.workItemId)
      const sequenceId = nil(record.sequence_id) ?? item?.sequence_id
      if (!sequenceId) return null
      const object = planeObject(located.planeProject.identifier, sequenceId, record.name ?? item?.name)
      const self = planeCredentials()?.accountId
      const bySelf = !!self && (record.comment?.actor_id ?? record.updated_by_id) === self
      const delivery: WebhookDelivery = { project, object: bySelf ? undefined : object, summary: `${name} ${object.key}` }

      if (name === 'workitem.comment.created') {
        delivery.comment = await parseComment(located, object, record)
        return delivery
      }
      if (deleted || name === 'workitem.archived') {
        delivery.statusChange = { object, status: 'closed' }
        return delivery
      }
      if (item && (name === 'workitem.created' || name === 'workitem.updated')) {
        const data = payload.data ?? {}
        const lookups = await planeLookups(located.planeProject.id)
        const issue = planeIssue(object, deliveredItem(item, data), lookups)
        const session = findObjectSession(project.id, object)
        const held = !!session && sessionHasActiveWork(session.id)
        const change = planeChange(name === 'workitem.created', held, data, payload.previous_attributes ?? {}, issue, lookups)
        delivery.statusChange = trackerStatusChange(PLANE_TRACKER, change)
        delivery.event = { name, payload: change }
      }
      return delivery
    },

    match(trigger, delivery) {
      if (!delivery.event) return null
      return matchTrackerEvent(PLANE_TRACKER, trigger.config as unknown as TriggerConfig, delivery.event.payload as TrackerChange)
    },
  },

  objects: {
    kinds: ['issue'],
    describe: object => `work item ${object.key}`,
    async context(_project, object) {
      const { planeProject, workItemId } = await locateObject(object)
      const p = planeProject.id
      const [item, comments, attachments, relations, links, items, members] = await Promise.all([
        getPlaneWorkItemRaw(p, workItemId),
        listPlaneComments(p, workItemId),
        listPlaneAttachments(p, workItemId),
        getPlaneRelations(p, workItemId),
        listPlaneLinks(p, workItemId),
        listPlaneWorkItems(p),
        listPlaneMembers(p),
      ])
      // Relations name work items by id only; one in another Plane project stays in ticket.json alone.
      const byId = new Map(items.map(i => [i.id, i]))
      const ref = (id: string | undefined, relation: string) => {
        const linked = id ? byId.get(id) : undefined
        return linked ? [{ key: `${planeProject.identifier}-${linked.sequence_id}`, relation, title: linked.name ?? '' }] : []
      }
      const parentId = typeof item.parent === 'string' ? item.parent : item.parent?.id
      const assignees = (item.assignees ?? []).map(planeUserName).filter(Boolean)
      return {
        key: object.key,
        heading: `${object.key}: ${item.name ?? ''}`,
        url: planeWorkItemUrl(object.key),
        facts: [item.state?.name ?? '', item.priority && item.priority !== 'none' ? `priority ${item.priority}` : '', assignees.length ? `assigned to ${assignees.join(', ')}` : ''],
        body: htmlToMarkdown(item.description_html, members),
        comments: comments.map(c => ({ author: memberName(members, c.actor), at: c.created_at ?? '', body: htmlToMarkdown(c.comment_html, members) })),
        contents: `Plane work item with every field (state, labels, assignees expanded), the description in description_html and all ${comments.length} comments under "comments" as HTML (an actor is a member id, see "members"; a pasted image is an <image-component> whose src is the asset id, downloaded under its filename), plus "attachments", "relations" (work item ids per type) and "links"`,
        data: { ...item, comments, attachments, relations, links, members },
        files: [
          ...attachments.filter(a => a.is_uploaded !== false).map(a => ({
            id: a.id,
            name: a.attributes?.name || a.id,
            type: a.attributes?.type ?? '',
            size: a.attributes?.size,
            download: () => downloadPlaneAttachment(p, workItemId, a.id),
          })),
          ...pastedImageIds([item.description_html, ...comments.map(c => c.comment_html)]).map(id => ({
            id,
            name: `pasted image ${id}`,
            type: '',
            download: () => downloadPlaneAsset(id),
          })),
        ],
        links: [
          ...ref(parentId, 'parent'),
          ...items.filter(i => i.parent === workItemId).flatMap(i => ref(i.id, 'sub-work item')),
          ...Object.entries(relations).flatMap(([type, ids]) => (Array.isArray(ids) ? ids : []).flatMap(id => ref(id, type.replaceAll('_', ' ')))),
        ],
      }
    },

    find(project, key) {
      const identifier = /^([A-Z][A-Z0-9]*)-\d+$/.exec(key)?.[1]
      if (!identifier || linkedProject('plane', identifier)?.id !== project.id) return null
      return { integration: 'plane', kind: 'issue', key }
    },
  },

  mentions: {
    // Whoever can comment on the work item may address Knecht: the Plane workspace is the gate.
    allowsAuthor: () => true,
  },

  capabilities: {
    async comment(_project, object, body, replyTo) {
      const { planeProject, workItemId } = await locateObject(object)
      const html = markdownToHtml(body, await listPlaneMembers(planeProject.id))
      await addPlaneComment(planeProject.id, workItemId, replyTo ? addressedTo(html, replyTo.person.id) : html, replyTo?.thread)
      return { url: planeWorkItemUrl(object.key) }
    },

    labels: {
      list: async (_project, object) => (await listPlaneLabels((await planeProjectOf(object)).id)).map(l => l.name),
      async apply(_project, object, add, remove) {
        const { planeProject, workItemId, item } = await locateObject(object)
        const labels = await listPlaneLabels(planeProject.id)
        const idOf = (name: string) => labels.find(l => l.name === name)?.id
        const removeIds = new Set(remove.map(idOf))
        const next = [...new Set([...(item.labels ?? []), ...add.map(idOf)])].filter((id): id is string => !!id && !removeIds.has(id))
        await updatePlaneWorkItem(planeProject.id, workItemId, { labels: next })
      },
    },

    statuses: {
      async targets(_project, object) {
        const { planeProject, workItemId } = await locateObject(object)
        return (await listPlaneStates(planeProject.id)).map(state => ({
          name: state.name,
          apply: () => updatePlaneWorkItem(planeProject.id, workItemId, { state: state.id }),
        }))
      },
    },

    // A work item takes several assignees: Knecht joins them and leaves again, others keep it.
    assignee: {
      async take(_project, object) {
        const self = requireSelf()
        const { planeProject, workItemId, item } = await locateObject(object)
        const holders = item.assignees ?? []
        if (holders.includes(self)) return null
        await updatePlaneWorkItem(planeProject.id, workItemId, { assignees: [...holders, self] })
        const previous = holders[0]
        return previous ? { id: previous, name: memberName(await listPlaneMembers(planeProject.id), previous) } : null
      },
      async handBack(_project, object, to) {
        const self = requireSelf()
        const { planeProject, workItemId, item } = await locateObject(object)
        const members = await listPlaneMembers(planeProject.id)
        const holders = item.assignees ?? []
        const others = holders.filter(id => id !== self)
        const names = others.map(id => memberName(members, id)).filter(Boolean).join(', ') || 'nobody'
        const holder = others.length === 1 ? { id: others[0]!, name: memberName(members, others[0]!) } : null
        if (!holders.includes(self)) return { summary: `left ${object.key} with ${names}`, holder }
        if (others.length) {
          await updatePlaneWorkItem(planeProject.id, workItemId, { assignees: others })
          return { summary: `left ${object.key} with ${names}`, holder }
        }
        const creator = item.created_by && item.created_by !== self ? { id: item.created_by, name: memberName(members, item.created_by) } : null
        for (const person of [to, creator]) {
          if (person && await updatePlaneWorkItem(planeProject.id, workItemId, { assignees: [person.id] }).then(() => true, () => false)) {
            return { summary: `handed ${object.key} back to ${person.name}`, holder: person }
          }
        }
        await updatePlaneWorkItem(planeProject.id, workItemId, { assignees: [] })
        return { summary: `left ${object.key} unassigned`, holder: null }
      },
    },
  },

  runResult: { noun: 'work item' },
}
