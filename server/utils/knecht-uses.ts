import { createError } from 'h3'
import type { Knecht, NewKnecht } from '#server/db/schema'
import { listKnechte, requireKnecht, updateKnecht } from '#server/stores/knechte'
import { knechtMemory, projectMemory, type Memory } from '#server/stores/notes'
import { listProjects, updateProjectConfig } from '#server/stores/projects'
import { listWorkflowRows, updateWorkflow } from '#server/stores/workflows'
import { agentConfigView, putAgentConfigFile } from '#server/utils/agent-config'
import { AGENT_CONFIG_JSON } from '#shared/utils/agent-config'
import { promptCallsAgent, renameAgentInPrompt } from '#shared/utils/prompt-tokens'
import { callsAgent, renameAgentCalls } from '#shared/utils/workflow'

export interface KnechtUse {
  kind: 'workflow' | 'project' | 'knecht' | 'config'
  to: string
  name: string
  avatar?: string | null
  // Its text comes from a repository and only changes there.
  synced?: boolean
}

const JSON_STRING_RE = /"(?:[^"\\]|\\.)*"/g
const jsonStrings = (json: string) => (json.match(JSON_STRING_RE) ?? []).map(s => JSON.parse(s) as string)

interface StoredPrompt {
  use: KnechtUse
  calls: (name: string) => boolean
  rename?: (oldName: string, newName: string) => void
}

function textPrompt(use: KnechtUse, prompt: string, save?: (prompt: string) => void): StoredPrompt {
  return {
    use,
    calls: name => promptCallsAgent(prompt, name),
    rename: save && ((oldName, newName) => save(renameAgentInPrompt(prompt, oldName, newName))),
  }
}

function promptWithMemory(use: KnechtUse, prompt: string, save: (prompt: string) => void, memory: Memory, ownerId: number): StoredPrompt {
  const callingNotes = (name: string) => memory.list(ownerId).filter(n => promptCallsAgent(n.text, name))
  return {
    use,
    calls: name => promptCallsAgent(prompt, name) || callingNotes(name).length > 0,
    rename: (oldName, newName) => {
      save(renameAgentInPrompt(prompt, oldName, newName))
      try {
        for (const note of callingNotes(oldName)) memory.update(note, { text: renameAgentInPrompt(note.text, oldName, newName) })
      }
      catch {
        throw createError({ statusCode: 400, statusMessage: `name: This name does not fit into the memory of ${use.name}. Shorten a note there first.` })
      }
    },
  }
}

// Scripts of a skill stay out: there, "@name" can be a decorator.
function configPrompt(path: string, content: string, synced: boolean): StoredPrompt[] {
  const use: KnechtUse = { kind: 'config', to: '/settings/agent', name: path, synced }
  const save = synced ? undefined : (changed: string) => putAgentConfigFile(path, changed)
  if (path.endsWith('.md')) return [textPrompt(use, content, save)]
  if (path !== AGENT_CONFIG_JSON) return []
  return [{
    use,
    calls: name => jsonStrings(content).some(s => promptCallsAgent(s, name)),
    rename: save && ((oldName, newName) => save(content.replace(JSON_STRING_RE, (literal) => {
      const value = JSON.parse(literal) as string
      return promptCallsAgent(value, oldName) ? JSON.stringify(renameAgentInPrompt(value, oldName, newName)) : literal
    }))),
  }]
}

// Every prompt that Knecht stores. What lists or renames the calls of a Knecht reads them from here.
function storedPrompts(): StoredPrompt[] {
  const config = agentConfigView()
  return [
    ...listWorkflowRows().map(({ id, name, steps, draftSteps }): StoredPrompt => ({
      use: { kind: 'workflow', to: `/workflows/${id}`, name },
      calls: agent => callsAgent([...steps, ...draftSteps ?? []], agent),
      rename: (oldName, newName) => {
        renameAgentCalls(steps, oldName, newName)
        if (draftSteps) renameAgentCalls(draftSteps, oldName, newName)
        updateWorkflow(id, { steps, draftSteps })
      },
    })),
    ...listProjects().map(p => promptWithMemory(
      { kind: 'project', to: `/projects/${p.id}/settings/agent`, name: p.name },
      p.agentInstructions,
      agentInstructions => updateProjectConfig(p.id, { agentInstructions }),
      projectMemory,
      p.id,
    )),
    ...listKnechte().map(k => promptWithMemory(
      { kind: 'knecht', to: `/knechte/${k.id}`, name: `@${k.name}`, avatar: k.avatar },
      k.instructions,
      instructions => updateKnecht(k.id, { instructions }),
      knechtMemory,
      k.id,
    )),
    ...config.files.flatMap(({ path, content }) => content ? configPrompt(path, content, config.source === 'github') : []),
  ]
}

export function knechtUses(): Record<number, KnechtUse[]> {
  const prompts = storedPrompts()
  return Object.fromEntries(listKnechte().map(({ id, name }) => [
    id,
    prompts.filter(p => !(p.use.kind === 'knecht' && p.use.name === `@${name}`) && p.calls(name)).map(p => p.use),
  ]))
}

export function patchKnecht(id: number, values: Partial<NewKnecht>, { updateCalls = false } = {}): Knecht {
  const { name: oldName } = requireKnecht(id)
  const newName = values.name
  if (!updateCalls || !newName || newName === oldName) return updateKnecht(id, values)
  return updateKnecht(id, values, () => {
    for (const prompt of storedPrompts()) {
      if (prompt.calls(oldName)) prompt.rename?.(oldName, newName)
    }
  })
}
