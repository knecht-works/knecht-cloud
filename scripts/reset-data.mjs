// Resets all user data back to a fresh state: deletes every project and workflow with everything
// that belongs to them, and creates the starter workflows again. The instance setup is kept: the
// GitHub App, members, integration connections, settings and the AI key.
//
// Usage: npm run data:reset [-- -y], or npm run data:reset:vm for the dev VM.
// Honors the same env vars as the app (KNECHT_DB_PATH, KNECHT_DATA_DIR, KNECHT_PROJECTS). It runs
// the app's own delete code, so no list in here has to follow the schema.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { createJiti } from 'jiti'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)

const dbPath = process.env.KNECHT_DB_PATH || '.data/knecht.db'
if (!existsSync(dbPath)) {
  console.error(`No database at ${resolve(dbPath)}: set KNECHT_DB_PATH.`)
  process.exit(1)
}

if (!process.argv.includes('-y')) {
  console.log(`This deletes ALL projects, workflows, triggers, sessions and runs in ${resolve(dbPath)},`)
  console.log('with their environments, checkouts, dumps, shared folders and logs.')
  console.log('The setup (GitHub App, members, settings, AI key) is kept.')
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question('Continue? [y/N] ')
  prompt.close()
  if (answer.trim().toLowerCase() !== 'y') {
    console.error('Aborted.')
    process.exit(1)
  }
}

const jiti = createJiti(import.meta.url, {
  alias: { '#server': `${root}/server`, '#shared': `${root}/shared`, '~': `${root}/app` },
  // Exists only inside the Nitro build, and nothing that runs in here calls it.
  virtualModules: { 'nitropack/runtime': {} },
})
const { migrateDatabase } = await jiti.import('#server/db/migrate')
const { listProjects } = await jiti.import('#server/stores/projects')
const { deleteProject } = await jiti.import('#server/utils/projects')
const { createSecurityWorkflow } = await jiti.import('#server/utils/security-trigger')
const { updateSettings } = await jiti.import('#server/utils/settings')
const { deleteWorkflow, listWorkflowRows } = await jiti.import('#server/stores/workflows')
const { seedWorkflows } = await jiti.import('#server/workflows/index')

migrateDatabase()
for (const project of listProjects()) {
  console.log(`Deleting ${project.fullName}`)
  await deleteProject(project.id)
}
for (const workflow of listWorkflowRows()) deleteWorkflow(workflow.id)
updateSettings({ workflowsSeeded: false })
seedWorkflows()
createSecurityWorkflow()

console.log('Done. Restart the app if it is running.')
