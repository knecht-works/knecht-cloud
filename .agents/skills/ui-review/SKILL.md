---
name: ui-review
description: Review the UI and UX of a change in the running Knecht dashboard. Derives the affected pages and flow from the diff, captures before and after screenshots and a video of the flow with Playwright, checks design, text, UX and layout, and writes findings.json and summary.md. Use when asked for a UI review, a UX check, screenshots or a video of a change, in CI or on a devbox.
---

# UI review

Review what a change does to the dashboard as a user sees it. Never edit app code; write only
into the output directory.

| Variable | Meaning | Default |
|---|---|---|
| `UI_REVIEW_URL` | The running dev dashboard that serves this checkout | `http://lvh.me:${KNECHT_DEV_PORT:-3333}` |
| `UI_REVIEW_BASE` | The ref the change is compared against | `origin/main` |
| `UI_REVIEW_OUT` | Output directory | `.ui-review` |

`SKILL_DIR` is the directory of this file. The capture script reads `KNECHT_TEST_AUTH` from the
environment or `./.env`; never print it. The dev server must serve this checkout with hot reload,
because the before state is made by swapping files in it.

## 1. Understand the change

- Read the diff since `git merge-base $UI_REVIEW_BASE HEAD` under `app/`, `shared/` and the
  `server/` code those call.
- Read `DESIGN.md` and look through `app/components/` until you know what already exists.
- Pick the pages, the states and one short flow that shows the change. If the change is not
  visible in the UI, say so in the summary, write `[]` to `findings.json` and stop.

## 2. Capture

Once per machine: `npm --prefix "$SKILL_DIR/scripts" ci` and
`npx --prefix "$SKILL_DIR/scripts" playwright install chromium`.

Write `$UI_REVIEW_OUT/flow.mjs`. It gets a logged-in Playwright `page`, `shot(name)` (full-page
screenshot, axe and the layout shift so far) and `api(path)` (JSON from the dashboard API):

```js
export default async ({ page, shot, api }) => {
  const [project] = await api('/api/projects')
  await page.goto(`/projects/${project.id}`)
  await shot('project-overview')
}
```

- Keep it under 20 seconds, it is also the video. It runs before and after, so guard steps that
  only exist after (`if (await x.count())`).
- Cover every UI state the change adds or touches (empty, pending, progress, error), the widths
  1440, 768 and 390 (`page.setViewportSize`), very long and very short texts (replace them via
  `page.evaluate`) and keyboard focus (`Tab`).
- Navigate, open, hover and type. Change data only when the change is about that action, once.
  Never do anything that reaches outside the instance (GitHub, Jira, Linear, Plane).

```bash
S="$SKILL_DIR/scripts"
bash "$S/swap.sh" before "$UI_REVIEW_BASE" "$UI_REVIEW_URL"
node "$S/capture.mjs" --url "$UI_REVIEW_URL" --flow "$UI_REVIEW_OUT/flow.mjs" --out "$UI_REVIEW_OUT/before"
bash "$S/swap.sh" after "$UI_REVIEW_BASE" "$UI_REVIEW_URL"
node "$S/capture.mjs" --url "$UI_REVIEW_URL" --flow "$UI_REVIEW_OUT/flow.mjs" --out "$UI_REVIEW_OUT/after" --video
```

Always run `swap.sh after`. Run captures one at a time. If the after capture fails (`error` in
`report.json`, `error.png`), fix the flow and capture again. The local server answers instantly,
which hides layout shifts: when the change touches how a page loads data, capture both again with
`--api-delay 800` into `before-slow` and `after-slow`, and reach the page by client-side
navigation (`page.evaluate(p => window.useNuxtApp().$router.push(p), path)`).

## 3. Review

Read every screenshot in `after/` individually next to its counterpart in `before/` (never stitch
or shrink screenshots into collages), and read both `report.json`.

First run the code-blind design, text and UX pass so a fresh reviewer inspects the screenshots
without code knowledge:

```bash
bash "$SKILL_DIR/scripts/blind-review.sh" "$UI_REVIEW_OUT" "<one sentence: what UI area changed>"
```

Pass extra screenshot paths relative to `$UI_REVIEW_OUT` as additional arguments if you captured
states outside `before/` and `after/`. Read `$UI_REVIEW_OUT/blind-findings.json` and merge its
findings with your own technical review below (deduplicate overlaps, keep valid blind UX/text/design
critiques even when the code explains them, and add `file` and `line` where clear).

**Design**
- Inconsistencies and deviations from `DESIGN.md` and from the existing components, including
  alignment, spacing, dividers and button prominence across the page.
- Decorative text that adds nothing: it should probably go.

**Text**
- Every text added or changed (labels, buttons, hints, progress, errors) is short, precise,
  concrete and unambiguous. Quote anything wordy, redundant or unclear (e.g. a button whose effect
  is not obvious) and suggest a better one.
- Texts side by side in cards take about the same height.

**UX**
- Judge the screenshots as a developer who barely knows Knecht (forget the code): is every state
  understandable without context, is every control placed where you expect it, and is the flow
  logical?
- Only what is needed often (what you want to click) is visible; the rest belongs in a
  collapsible.
- Elements that are only there to look good add noise: they should probably go.

**General**
- Layout shifts (`cls` of 0.1 or more, the slow captures): name the cause and how to prevent it.
- Nothing breaks at 768 or 390 px, or with very long or very short texts.
- Error messages appear where the error happens.
- New console errors and new axe violations compared with before. The seeded repos do not exist
  on GitHub, so requests about them (e.g. a project's branches) fail before and after alike.

Report only what you can point at in a screenshot or a measurement, and only what the change
caused or made worse. `major`: it hurts the user (unreadable, broken, misleading, the page jumps,
an error far from its cause). `minor`: everything else.

## 4. Results

`$UI_REVIEW_OUT/findings.json`, an array, empty when there is nothing:

```json
[{ "severity": "major", "category": "general", "title": "Project names overlap the run time", "detail": "With a long project name the chips run into the Avg run column.", "page": "/workflows", "screenshot": "after/workflows-long-name.png", "file": "app/components/KWorkflowRow.vue", "line": 115 }]
```

`category` is `design`, `text`, `ux` or `general`. `file` and `line` point at the cause when you
can tell.

`$UI_REVIEW_OUT/summary.md`, without a top-level heading, image paths relative to the output
directory:

```md
<one or two sentences: what the change does for the user>

### Screenshots
| Before | After |
|---|---|
| ![](before/project-overview.png) | ![](after/project-overview.png) |

### Flow
![](after/flow.gif) · [Video](after/flow.mp4)

### Findings
**Design**
- **major**: <what goes wrong> (`path:line`, `after/<shot>.png`)

### Checks
New axe violations: <n> · Console errors: <n> · Max layout shift: <cls>
```

Leave out categories without findings; write "None." when there are none at all. Leave out the
Before column for shots that have no before.
