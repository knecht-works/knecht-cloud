import { z } from 'zod'
import { listProjects, requireProject } from '#server/stores/projects'
import { defineTool } from '#server/tools/registry'
import { projectEnv } from '#shared/utils/env-spec'

export const listProjectsTool = defineTool({
  name: 'list_projects',
  description: 'Lists the projects: the GitHub repositories connected to Knecht.',
  scope: 'projects:read',
  input: z.object({}),
  run: () => listProjects().map(p => ({
    id: p.id,
    fullName: p.fullName,
    defaultBranch: p.defaultBranch,
    framework: p.framework,
    frameworkVersion: p.frameworkVersion,
  })),
})

export const getProjectTool = defineTool({
  name: 'get_project',
  description: 'Returns one project\'s configuration: environment, boot commands, agent instructions. Env var values are left out.',
  scope: 'projects:read',
  input: z.object({ projectId: z.number().int() }),
  run: ({ projectId }) => {
    const p = requireProject(projectId)
    const env = projectEnv(p)
    return {
      id: p.id,
      fullName: p.fullName,
      defaultBranch: p.defaultBranch,
      private: p.private,
      framework: p.framework,
      frameworkVersion: p.frameworkVersion,
      ddevEnv: p.ddevEnv,
      phpVersion: env.phpVersion.value,
      nodeVersion: env.nodeVersion.value,
      packageManager: env.packageManager.value.name,
      database: env.database.value,
      devServer: env.devServer.value,
      previewPort: env.previewPort.value,
      envVarKeys: p.envVars?.map(v => v.key) ?? null,
      sharedFolders: env.sharedFolders.value,
      bootCommands: env.bootCommands.value,
      agentInstructions: p.agentInstructions,
      mentionsEnabled: p.mentionsEnabled,
    }
  },
})
