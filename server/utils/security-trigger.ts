import type { Step } from '#shared/utils/workflow'

export const SECURITY_WORKFLOW_STEPS: Step[] = [
  { type: 'ddev-start', id: 'boot', label: 'Boot the site' },
  { type: 'create-branch', id: 'branch', name: 'knecht/security-{{ run.id }}' },
  {
    type: 'ai',
    id: 'update',
    label: 'Make the updates',
    prompt: 'Close these security issues with dependency updates. Update only the packages they need: name them in the update command (`composer update <packages>` without `--with-dependencies`) and add another package only when the package manager says it must move. Stay on the current major version of every package unless the package that closes an issue requires the next one. Never make an update that breaks the site: read the release notes of every package that moves beyond a patch release, and leave out an update whose breaking changes you cannot handle safely, saying why. The updates below are a suggestion: if one does not resolve, find one that does. Then check in the browser, not with curl, that the site still works: open the home page, click through at least three pages linked from it, open the control panel login if the site has one, and read the browser console and the application logs for errors. If the site has fewer pages, say which ones you checked. Commit in the style of the repository; use --no-verify only if a hook fails for a reason unrelated to the change. Do not push or open a pull request.\n\n{{ inputs.body }}',
    output: 'summary: string\ncommitted: boolean',
  },
  {
    type: 'if',
    id: 'committed',
    label: 'Anything committed?',
    conditions: [[{ left: '{{ steps.update.json.committed }}', op: 'eq', right: 'true' }]],
    then: [{
      type: 'create-pr',
      id: 'pr',
      title: 'Security updates',
      body: '{{ steps.update.json.summary }}\n\n{{ inputs.body }}',
    }],
    else: [],
  },
]
