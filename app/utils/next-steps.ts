import { SETUP_RUN_NAME } from '#shared/utils/setup'
import { sessionPrs, type SessionView } from '~/utils/session'

export interface NextStep {
  id: 'merge' | 'task' | 'tracker' | 'security'
  title: string
  text: string
  done: boolean
  // The pull request of the setup.
  href?: string
}

// What is left between a project that boots and one Knecht works on by itself. Read from what is there, so it holds for every project.
export function nextSteps(sessions: Pick<SessionView, 'id' | 'objects' | 'runs'>[], has: { tracker: boolean, securityWorkflow: boolean }): NextStep[] {
  const setup = sessions.find(session => session.runs.some(run => run.workflow === SETUP_RUN_NAME))
  const pullRequest = setup && sessionPrs(setup)[0]
  const steps: NextStep[] = [
    ...(pullRequest ? [{ id: 'merge' as const, title: 'Merge the setup pull request', text: 'New sessions boot once it is merged.', done: pullRequest.closed, href: pullRequest.url }] : []),
    { id: 'task', title: 'Give Knecht its first task', text: 'Fix a bug, change a text or add a page.', done: sessions.some(session => session !== setup) },
    { id: 'tracker', title: 'Connect your tracker', text: 'Link Jira, Linear or Plane, so work can start from a ticket.', done: has.tracker },
    { id: 'security', title: 'Automate security updates', text: 'A workflow updates vulnerable packages on its own and opens a pull request.', done: has.securityWorkflow },
  ]
  // What is done moves up, so the open steps stay together below it.
  return [...steps.filter(step => step.done), ...steps.filter(step => !step.done)]
}
