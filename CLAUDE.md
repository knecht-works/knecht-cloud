# CLAUDE.md

Lint, tests and the commit-msg hook enforce the mechanical rules (imports, store queries, form controls, dashes, component prefixes, comment dividers, commit format). Run `npm run lint`, `npm run typecheck` and `npm test` before calling work done.

What the checks cannot judge:

- Make the smallest change that solves the task. Nothing speculative, no unrequested options or abstractions, no edits to adjacent code.
- Comments: none by default. Only a non-obvious why (a constraint, a workaround, an invariant) in one or two lines. Never restate the code, narrate history, or explain how Vue, Nuxt or SQLite work.
- `feat:` and `fix:` subjects become user-facing changelog lines: one visible behavior change per commit, described as behavior ("Workflows can be exported as YAML", not "add serializeWorkflow"). `fix:` only for behavior that shipped in a release; unreleased fixes and polish are `chore:`. Reasoning and edge cases go in the body.
