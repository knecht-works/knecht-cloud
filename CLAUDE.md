# CLAUDE.md

Lint, tests and the commit-msg hook enforce the mechanical rules (imports, store queries, form controls, dashes, component prefixes, comment dividers, commit format). Run `npm run lint`, `npm run typecheck` and `npm test` before calling work done.

## Talking to the user

- Answer in German. Explain a new concept in plain words first, with a concrete before/after example, in at most five lines. For a design proposal, say in one line how Coolify, Vercel or Cloudflare solve it.
- Do small, reversible steps yourself and report them: implementing what was agreed, local commits, cleaning up your own test data, pushing a PR branch after green checks. Ask only for product decisions, force-pushes to shared branches, pushes to `main` or `releases/*`, and deleting anything you did not create.
- If the task leaves real constraints open (compatibility with existing installs, migrations, where a setting lives), ask for all of them at once at the start, not one per round.
- End every reply that changed something with a short status: which repo, committed or not, pushed or not, how it was verified, and what the user can try in at most three steps.

## Working

- Make the smallest change that solves the task. Nothing speculative, no unrequested options or abstractions, no edits to adjacent code. Reuse existing components and their spacing instead of building a second variant.
- Fix the cause, not the symptom. If you propose a patch anyway, call it a patch and name the structural alternative. Try something before arguing that it cannot work.
- Work on the current branch. No extra worktrees, branches or PRs unless asked; fixes found while testing a PR go into that PR.
- Before calling a UI change done, look at it in the running dashboard (`scripts/dev-login.sh` for a session) after a hard reload, light and dark. For session or environment lifecycle changes, click through running, failed, cancelled, stopped and archived.
- Comments: none by default. Only a non-obvious why (a constraint, a workaround, an invariant) in one or two lines. Never restate the code, narrate history, or explain how Vue, Nuxt or SQLite work.

## Product principles

- An app that runs locally must run in Knecht without changes to the project.
- Prefer the simpler solution over guarding rare edge cases. Tickets come from the team's own tools; do not make code complicated to defend against them.
- A patch release contains only fixes.

## Commits

- `feat:` and `fix:` subjects become user-facing changelog lines: one visible behavior change per commit, described as behavior ("Workflows can be exported as YAML", not "add serializeWorkflow"). Reasoning and edge cases go in the body.
- A bug fix is `fix:`, also when the bug never shipped. Polish (copy, spacing, colors) and internal work are `chore:`, `refactor:`, `test:`, `docs:` or `ci:`.
- ADRs (`docs/adr/`) never go into a feature PR.
