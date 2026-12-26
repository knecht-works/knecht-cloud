export const liveTopics = {
  projects: 'projects',
  project: (id: number) => `project:${id}`,
  runs: 'runs',
  session: (id: number) => `session:${id}`,
  workflows: 'workflows',
  triggers: 'triggers',
  integrations: 'integrations',
  members: 'members',
  invites: 'invites',
  hostPressure: 'host-pressure',
}
