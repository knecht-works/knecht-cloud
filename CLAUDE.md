# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## 5. Writing Conventions

**No em-dashes. Ever.**

Never use an em-dash (the `—` character) anywhere: not in code, comments, strings, UI copy, docs, config, or commit messages. Rephrase instead with a colon, comma, parentheses, or two sentences. Do not substitute an en-dash either. This applies to the whole codebase, not just user-facing copy.

**No AI attribution in commits.**

Never add a `Co-Authored-By: Claude` trailer (or any Claude/Anthropic attribution) to commit messages. The author is always samuelreichor.

## 6. Commit Messages

**Conventional commits. feat/fix subjects are written for users.**

Format: `<type>: <subject>`, optionally scoped (`feat(builder): ...`). Types: `feat`, `fix`, `chore`, `refactor`, `test`, `docs`, `ci`. Breaking changes use `feat!:` / `fix!:`.

Only `feat:` and `fix:` subjects reach the release changelog (built by scripts/changelog-preview.sh; the dashboard shows the result to users). Write them as user-facing prose describing the visible behavior change, not the implementation:

- Good: `feat: Workflows can be exported and imported as YAML`
- Bad: `feat: add serializeWorkflow and workflowDocumentSchema`

Everything internal (refactors, tests, CI, dependencies) uses the other types and stays out of the changelog automatically. When a commit mixes a user-visible change with internal work, the user-visible part decides the type and subject.

Each `feat:`/`fix:` commit becomes one changelog line, so:

- One visible change per commit. Two unrelated changes are two commits, never one subject joined with commas.
- Subject under 90 characters, one sentence. Details, edge cases and the reasoning go in the body; the /release skill reads bodies when it writes the notes.
- `fix:` is for behavior that shipped in a release. A fix to something not yet released is `chore:` (or is squashed into its feature commit).
- Copy tweaks, spacing, colors and other polish are `chore:`, not `fix:`.
- A `feat:`/`fix:` that should stay out of the notes anyway carries a `Changelog: skip` trailer.

## 7. Comments

**Default: no comment. A comment must say something the code cannot.**

Allowed: a non-obvious WHY (a constraint, a bug being worked around, a surprising invariant), kept to one or two lines, placed where the reader would otherwise be confused.

Never write:
- Comments that restate the code, the name, or the type (`webserver: string | null // e.g. 'nginx-fpm'`)
- A header paragraph above every function, component, field, route, or ref
- History or provenance ("legacy", "before X existed", "increment 2", "kept for compatibility"): that belongs in an ADR or the commit message
- Section dividers (`// ── validation ──`)
- Comments that describe UI behavior the template already shows
- Comments explaining what the next few lines do when a well-named function would do it
- Comments explaining how a platform mechanism works (Teleport, fixed positioning, a watcher, a cascade, an index). The reader knows Vue, Nuxt, SQLite and the browser; only say what is specific to THIS code

Test: delete the comment. If the reader loses nothing, it should not exist. When you touch a file, do not add comments to code you did not change, and do not remove existing ones unless asked.

## 8. Colors

**One solid token system shared by app code and Nuxt UI (enforced by `knecht-colors/neutral-tokens`).**

All tokens live in `app/assets/css/main.css`. Never use raw Tailwind gray palettes (`zinc`, `neutral`, `gray`, `slate`, `stone`), raw hex classes (`bg-[#...]`), `color-mix()`, or color opacity slashes (`bg-elevated/50`, `border-(--status-error)/60`, `text-dimmed/50`). Only `bg-black/*` image scrims are allowed.

- **Surfaces (4 solid steps):** `bg-base` (canvas, sidebar, terminal, recessed drawers revealed behind cards like expanded table/step rows), `bg-default` (cards, panels, modals, dropdowns, disabled inputs), `bg-elevated` (active inputs and their select menus, chat prompt, code blocks and tool outputs, neutral badges, inline code, table headers), `bg-accented` (icon boxes, filter chips, active segmented controls, switch/progress tracks). Never use `bg-muted`.
- **Hover & active fills (enforced by `knecht-design/hover-fill`, shown in the kitchen sink):** anything with its own box (nav item, menu item, small row, tile, chip) hovers with a fill: `bg-hover` on `bg-base` and `bg-default`, `bg-accented` on `bg-elevated`. Full-width rows (table rows, list rows, rows in `bg-base` drawers) are large surfaces and hover with `bg-elevated` instead; the rule only allows that in the files listed in `eslint.config.mjs`. Active uses the same fill and stays there. Text goes `text-muted`, `text-default` on hover, `text-highlighted` when active; the icon inherits the text color (only an active nav icon is primary). Status surfaces hover with `hover:brightness-125`. Large cards hover with `border-accented` only and keep their icon box static. Inline links and bare icons get no fill, only one text step.
- **Neutral text (4 steps):** `text-highlighted` (headings, active labels), `text-default` (body text), `text-muted` (descriptions, metadata, neutral badges), `text-dimmed` (placeholders, separators, disabled). Never use `text-toned`. Avoid decorative icons.
- **Borders (3 steps):** `border-muted` (inner dividers), `border-default` (cards, inputs, modals), `border-accented` (interactive hover borders).
- **Status surfaces (solid, always borderless, enforced by `knecht-design/status-surface`):** `--primary` / `--primary-bg`, and `--status-{error,orange,amber}` with `-bg`. Colored status surfaces never have a border and never use gray (`text-muted` / `text-dimmed`) copy inside (use the matching status text color, or `text-highlighted` for links).
- **Badges & status dots (`knecht-design/no-ubadge`, `knecht-design/no-status-dot-with-text`):** Use borderless `KStatusBadge` or `KLastUsedBadge`, never `UBadge`. Never place `KStatusDot` before status text; status text alone suffices, and a dot is only allowed when there is no space for a badge and no status text is shown.
- **Charts & Health:** `--chart-{green,red,orange,amber,blue,purple,neutral}`.
- **Third-party logos & frameworks:** `--brand-<company>` (e.g. `--brand-jira`, `--brand-sentry`, `--brand-craft`).
- **Buttons (3 allowed styles, enforced by `knecht-forms/button-variant`):** `solid` (`primary`, `neutral`, `error`) for main actions (text or icon), `subtle` (`neutral`) for secondary actions (text or icon), and `ghost` (`neutral`) for small icons only (never text).
- **Field layout (shown in the kitchen sink, `knecht-forms/help-below`):** forms with more than one field sit in `k-fields`, which sets every gap to 16px. A field fills the row unless it carries `k-field-25`, `k-field-50` or `k-field-75`; the widths of a row add up to 100, so rows end on the same edge. The widths apply once the form itself is wide enough, below that every field stacks. A description always sits below its field (`help`), never beside the label (`hint`) or above the field (`description`). An element with `k-field-break` starts a new row, `<hr class="border-muted">` separates groups, and a `text-sm font-medium text-highlighted` headline names them. Workflow step fields set `width` in their step definition.
- **Fonts & type scale (`knecht-design/type-scale`, `knecht-design/rare-mono`, `knecht-design/no-uppercase-label`):** Geist Sans in sentence case (no `uppercase` or wide tracking) is the default for all UI text (`tabular-nums` for numbers and dates). Use only `text-xs`, `text-sm`, and `text-xl`, with `text-2xl` reserved strictly for `KTopBar`, `KLogo`, and `KMetric`, `text-lg` for the section headings in `KSessionHeader` and `KSystemPanel`, and `text-base` for release note headings in `KSystemPanel` (per-file exceptions in `eslint.config.mjs`). Reserve `k-mono` / `.k-code` strictly for real code, logs, terminal output, diffs, URLs, slash commands, and variable paths.
