// Replaces projects, sessions, runs and triggers with a fixed dataset that shows the dashboard in
// its usual states: a busy project, a project with a very long name, one without sessions, failed,
// cancelled and closed sessions, pull requests, run-on-demand, scheduled and paused triggers, and a
// workflow without triggers. The repos do not exist, so nothing here may boot or run.
// Needs the starter workflows (the server seeds them when it starts).
// Usage: npm run db:seed:ui-review
import Database from 'better-sqlite3'

const db = new Database(process.env.KNECHT_DB_PATH || '.data/knecht.db')
db.pragma('journal_mode = WAL')
db.pragma('busy_timeout = 5000')

const now = Math.floor(Date.now() / 1000)
const ago = min => now - min * 60
const workflow = name => db.prepare('SELECT id, steps FROM workflows WHERE name = ?').get(name)

const starters = ['boot-and-preview', 'demo-pr', 'Security updates']
for (const name of starters) {
  if (!workflow(name)) throw new Error(`Starter workflow "${name}" missing: start the server once, then seed again`)
}

const ddevEnv = (phpVersion, nodeVersion = '22') => JSON.stringify({
  webserver: 'nginx-fpm', phpVersion, dbType: 'mariadb', dbVersion: '10.11', nodeVersion, packageManager: 'npm',
})

// Repo ids far above any real one, so a later real connect can never collide.
const projects = [
  { key: 'stadtportal', repoId: '990100001', owner: 'knecht-works', name: 'typo3-stadtportal', branch: 'main', framework: 'typo3', version: '13.4', php: '8.3' },
  { key: 'long', repoId: '990100002', owner: 'mustermann-partner-digitalagentur', name: 'kundenportal-relaunch-2027-mehrsprachig-mit-single-sign-on', branch: 'develop', framework: 'craftcms', version: '5.5', php: '8.3' },
  { key: 'empty', repoId: '990100003', owner: 'klinikum-nord', name: 'wp-relaunch', branch: 'main', framework: 'wordpress', version: '6.7', php: '8.2' },
  { key: 'shop', repoId: '990100004', owner: 'handelshaus', name: 'shopware-b2b', branch: 'main', framework: 'shopware6', version: '6.6', php: '8.3' },
  { key: 'kanzlei', repoId: '990100005', owner: 'kanzlei-roth', name: 'laravel-mandantenportal', branch: 'staging', framework: 'laravel', version: '11', php: '8.3' },
  { key: 'verein', repoId: '990100006', owner: 'verein-gruen', name: 'drupal-events', branch: 'main', framework: 'drupal11', version: '11.1', php: '8.3' },
]

const longLogLine = `Error: composer install failed: Your requirements could not be resolved to an installable set of packages. Problem 1 - Root composer.json requires craftcms/cms ^5.5 -> satisfiable by craftcms/cms[5.5.0, ..., 5.5.9] but these were not loaded, likely because it conflicts with another require. ${'vendor/mustermann/sso-bridge/src/Provider/OpenIdConnect/'.repeat(4)}TokenValidator.php`

// Per project: sessions, newest last. Each session holds its runs, oldest first.
const sessions = {
  stadtportal: [
    { status: 'closed', tier: 'preview', minAgo: 60 * 24 * 6, runs: [{ wf: 'boot-and-preview', status: 'success', s: 41 }] },
    { status: 'open', tier: 'code', minAgo: 60 * 26, object: { kind: 'issue', key: '214', title: 'Footer links point to the old Impressum page' }, runs: [{ wf: 'demo-pr', status: 'success', s: 188, pr: 'https://github.com/knecht-works/typo3-stadtportal/pull/215' }] },
    { status: 'open', tier: 'preview', minAgo: 45, runs: [{ wf: 'boot-and-preview', status: 'success', s: 38 }, { wf: 'boot-and-preview', status: 'success', s: 12, title: 'Reboot after composer update' }] },
  ],
  long: [
    { status: 'open', tier: 'preview', minAgo: 60 * 5, runs: [{ wf: 'boot-and-preview', status: 'failed', s: 74, log: longLogLine }] },
    { status: 'open', tier: 'code', minAgo: 90, object: { kind: 'issue', key: '1043', title: 'Single sign-on redirects to the English start page even when the browser language is German or French' }, runs: [{ wf: 'demo-pr', status: 'success', s: 251, pr: 'https://github.com/mustermann-partner-digitalagentur/kundenportal-relaunch-2027-mehrsprachig-mit-single-sign-on/pull/1044' }] },
  ],
  empty: [],
  shop: Array.from({ length: 6 }, (_, i) => ({
    status: i < 3 ? 'closed' : 'open',
    tier: i % 2 ? 'code' : 'preview',
    minAgo: 60 * 24 * (6 - i) + 30,
    runs: [{ wf: i % 2 ? 'demo-pr' : 'boot-and-preview', status: 'success', s: 30 + i * 17, pr: i % 2 ? `https://github.com/handelshaus/shopware-b2b/pull/${128 + i}` : null }],
  })),
  kanzlei: [
    { status: 'open', tier: 'preview', minAgo: 60 * 3, runs: [{ wf: 'boot-and-preview', status: 'cancelled', s: 9 }] },
    { status: 'open', tier: 'preview', minAgo: 75, runs: [{ wf: 'boot-and-preview', status: 'failed', s: 12, log: 'ddev start: port 443 is already in use' }] },
  ],
  verein: [
    { status: 'closed', tier: 'preview', minAgo: 60 * 24 * 12, runs: [{ wf: 'boot-and-preview', status: 'success', s: 64 }] },
  ],
}

const insertProject = db.prepare(`
  INSERT INTO projects (repo_provider, repo_id, owner, name, full_name, default_branch, private, framework, framework_version, ddev_env, favicon)
  VALUES ('github', @repoId, @owner, @name, @fullName, @branch, 1, @framework, @version, @ddevEnv, '')`)
const insertSession = db.prepare(`
  INSERT INTO sessions (project_id, status, branch, base_branch, env_state, tier, created_at, closed_at)
  VALUES (@projectId, @status, @branch, @baseBranch, @envState, @tier, @createdAt, @closedAt)`)
const insertObject = db.prepare(`
  INSERT INTO session_objects (session_id, project_id, integration, kind, key, url, title, status, created_at)
  VALUES (@sessionId, @projectId, 'github', @kind, @key, @url, @title, 'open', @createdAt)`)
const insertRun = db.prepare(`
  INSERT INTO runs (project_id, session_id, workflow, title, workflow_id, status, kind, trigger, object_id, branch, pr_url, log, started_at, finished_at, created_at)
  VALUES (@projectId, @sessionId, @workflow, @title, @workflowId, @status, 'workflow', 'manual', @objectId, @branch, @prUrl, @log, @startedAt, @finishedAt, @startedAt)`)
const insertStep = db.prepare(`
  INSERT INTO run_steps (run_id, step_index, step_id, type, status, started_at, finished_at)
  VALUES (@runId, @stepIndex, @stepId, @type, @status, @startedAt, @finishedAt)`)
const insertTrigger = db.prepare(`
  INSERT INTO triggers (source, workflow_id, project_ids, cron, next_fire_at, config, active)
  VALUES (@source, @workflowId, @projectIds, @cron, @nextFireAt, '{}', @active)`)

db.transaction(() => {
  for (const table of ['followups', 'run_steps', 'runs', 'session_objects', 'sessions', 'triggers', 'project_links', 'security_plans', 'projects']) {
    db.prepare(`DELETE FROM ${table}`).run()
  }
  db.prepare(`DELETE FROM workflows WHERE name NOT IN (${starters.map(() => '?').join(', ')})`).run(...starters)
  const audit = workflow('boot-and-preview')
  db.prepare(`INSERT INTO workflows (name, description, steps, published_at) VALUES ('Content audit', 'Checks every page for broken links and missing alt texts', ?, ?)`).run(audit.steps, now)

  const ids = {}
  for (const p of projects) {
    ids[p.key] = insertProject.run({ ...p, fullName: `${p.owner}/${p.name}`, ddevEnv: ddevEnv(p.php) }).lastInsertRowid
    for (const s of sessions[p.key]) {
      const branch = s.tier === 'code' ? `knecht/session-${s.minAgo}` : p.branch
      const sessionId = insertSession.run({
        projectId: ids[p.key], status: s.status, branch, baseBranch: p.branch,
        envState: s.status === 'closed' ? 'archived' : 'stopped', tier: s.tier,
        createdAt: ago(s.minAgo), closedAt: s.status === 'closed' ? ago(s.minAgo - 60) : null,
      }).lastInsertRowid
      const objectId = s.object
        ? insertObject.run({ sessionId, projectId: ids[p.key], ...s.object, url: `https://github.com/${p.owner}/${p.name}/issues/${s.object.key}`, createdAt: ago(s.minAgo) }).lastInsertRowid
        : null
      let startedAt = ago(s.minAgo)
      for (const r of s.runs) {
        const wf = workflow(r.wf)
        const finishedAt = startedAt + r.s
        const runId = insertRun.run({
          projectId: ids[p.key], sessionId, workflow: r.wf, title: r.title ?? s.object?.title ?? null, workflowId: wf.id,
          status: r.status, objectId, branch, prUrl: r.pr ?? null, log: r.log ?? '', startedAt, finishedAt,
        }).lastInsertRowid
        const steps = JSON.parse(wf.steps)
        // A run that did not succeed stopped in its first step.
        const ran = r.status === 'success' ? steps : steps.slice(0, 1)
        ran.forEach((step, i) => insertStep.run({
          runId, stepIndex: i, stepId: step.id, type: step.type, status: r.status,
          startedAt: startedAt + Math.floor(r.s * i / ran.length), finishedAt: startedAt + Math.floor(r.s * (i + 1) / ran.length),
        }))
        startedAt = finishedAt + 60 * 15
      }
    }
  }

  const nextMonth = new Date()
  nextMonth.setMonth(nextMonth.getMonth() + 1, 1)
  nextMonth.setHours(3, 0, 0, 0)
  const triggers = [
    { source: 'manual', wf: 'boot-and-preview', projects: ['stadtportal', 'long', 'shop', 'kanzlei', 'verein'], cron: null, active: 1 },
    { source: 'manual', wf: 'demo-pr', projects: ['stadtportal', 'long', 'shop'], cron: null, active: 1 },
    { source: 'schedule', wf: 'Security updates', projects: ['stadtportal', 'long', 'shop'], cron: '0 3 1 * *', active: 1 },
    { source: 'schedule', wf: 'boot-and-preview', projects: ['kanzlei'], cron: '0 6 * * 1', active: 0 },
  ]
  for (const t of triggers) {
    insertTrigger.run({
      source: t.source, workflowId: workflow(t.wf).id, projectIds: JSON.stringify(t.projects.map(k => Number(ids[k]))),
      cron: t.cron, nextFireAt: t.cron && t.active ? Math.floor(nextMonth.getTime() / 1000) : null, active: t.active,
    })
  }
})()

console.log(`seeded ${projects.length} projects for UI reviews into ${db.name}`)
