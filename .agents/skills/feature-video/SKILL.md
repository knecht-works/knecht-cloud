---
name: feature-video
description: Make a short showcase video (1920x1080 MP4 plus an outro PNG) of one Knecht feature from the running dev dashboard, for a release post, the marketing site or social media. Records the real flow with Playwright and adds a pointer, numbered captions, cuts over long waits and an outro card. Use when asked for a showcase, launch, demo or marketing video of a feature, or a video for a release.
---

# Feature video

A feature video is 20 to 45 seconds: the real dashboard goes through one story in two to four
beats, a caption names each, and an outro card closes. Everything on screen is the real UI doing
the real thing, shown as a whole window: no zooms, no dissolves, no time lapse. Write only into
the output directory. The one exception is a real bug of the dashboard that the film uncovers.

| Variable | Meaning | Default |
|---|---|---|
| `VIDEO_URL` | The running dev dashboard | `http://lvh.me:${KNECHT_DEV_PORT:-3333}` |
| `VIDEO_OUT` | Output directory, one per video | `.feature-video/<slug>` |

`SKILL_DIR` is the directory of this file. The scripts read `KNECHT_TEST_AUTH` from the
environment or `./.env` (see the `dashboard-auth` skill); never print it. They need `ffmpeg` on
the PATH. Once per machine: `npm --prefix "$SKILL_DIR/scripts" ci` and
`npx --prefix "$SKILL_DIR/scripts" playwright install chromium`.

## 1. Write the story

Before any code, read the commits and components of the feature and write down:

- **The one thing** a user can do now that they could not before, in their words. If it does not
  fit one sentence, the video has no message yet.
- **Two to four beats.** Each beat is one action and its visible result. A beat that only scrolls
  or shows a screen is cut.
- **A caption per beat:** a bold lead and a quieter rest. It explains what happens on screen and
  why, in the words of the interface ("Second boot, from a fresh checkout: the way every new
  session starts"), and sells nothing: no "runs itself", no "everything works". Nine words
  together for a beat of a few seconds, up to about thirteen when the beat lasts five or more.
  Social feeds autoplay muted, so the captions carry the story. Never a number or a claim that
  is not visible.
- **The outro:** the logo alone, in the middle. No headline, version, date or URL: the captions
  told the story, and the post around the video says the rest.

Show the story as a small table (time, on screen, caption) in your reply and carry on.

## 2. Stage it

- The video shows whatever the instance holds. Use a project a stranger may see: a public demo
  repository, no customer names, no private agent instructions, no tokens or real env values on
  screen.
- **Record against the marketing DB** when a page lists projects, sessions or workflows: it has
  parody project names and curated history. The "Marketing DB" section of the `marketing-shots`
  skill says how to build and start it (steps 1 to 3 and 5; the live boot is only for its
  shots) and how to go back to the dev DB. Stopping the dev server needs the user's yes.
- **Start where a user starts:** the page and the button the feature begins with, not a dialog
  that is already open.
- Put the instance into the starting state of the first beat by hand or through the API (the
  `dashboard-auth` skill), not inside the recorded flow.
- A flow that reaches outside the instance (opens a pull request, comments on a ticket, runs an
  agent that costs money) needs the user's yes first. So does deleting anything to get back to a
  starting state.
- Only what ships: nothing behind a flag, nothing unannounced, even in the background.

## 3. Write the flow

`$VIDEO_OUT/flow.mjs` gets a logged-in Playwright `page` (1440x900, dark), `api(path)` (JSON from
the dashboard API) and the director `v`. The recording starts when the flow does:

```js
export default async ({ page, api, v }) => {
  await page.goto('/projects')
  await v.hold(600)

  v.say('Add a repository', 'and Knecht reads it')
  await v.click(page.getByRole('button', { name: 'New project', exact: true }))
  await v.type(page.getByLabel('Repository'), 'europa')
  await v.hold(1200)

  v.say('The setup runs', 'on the project page')
  await v.click(page.getByRole('button', { name: 'Set up project' }))
  await v.hold(1800)
  await v.cut(() => page.getByText('Booting from a fresh checkout').waitFor({ timeout: 900_000 }))
  await v.hold(1800)
  await v.cut(() => page.getByRole('button', { name: 'Finish setup' }).waitFor({ timeout: 900_000 }))
  await v.hold(1500)

  v.outro()
}
```

| Call | What it does |
|---|---|
| `v.say(lead, rest)` | The caption from now until the next one, numbered. `v.say(null)` clears it |
| `v.title(text)` | A caption without a number, for an opening line |
| `v.click(locator, { position, trial })`, `v.type(locator, text)`, `v.move(locator, position)` | The pointer glides there first, then the real action runs. `position` is a point inside the element instead of its middle. `trial: true` shows the click without doing it |
| `v.press(combo)` | A shortcut such as `ControlOrMeta+V`, with its keys shown in the film |
| `v.hold(ms)` | Stay on a result |
| `v.cut(work)` | A wait the film leaves out, as a hard cut |
| `v.outro()` | The card the film ends on: the logo |

- **The result comes first.** The first three seconds show the feature at work, never a login, an
  empty page or a logo.
- **Click where the change will show.** A click in the middle of an editor followed by a paste
  that fills its first line looks like a mistake: pass `position`.
- **End on the result.** The film stops at the screen that proves the feature worked, held for
  3 s. What a user does afterwards is another video.
- **Slow enough to follow.** Hold 1 to 1.5 s after every result and 3 s on the last ones. The end
  of a film is where it gets hasty: give the result and the last beat the longest holds. A new
  caption starts with its beat, never in the middle of an action.
- **Nothing happens without a cause on screen.** Text that appears from a paste gets `v.press`,
  so the keys show.
- **Short waits play as they are, long ones are cut to their turning points.** A wait of up to
  about three seconds (an upload, a page loading) needs no call at all. Never speed a wait up: a
  time lapse stutters and shows every half-done state. For a long one (booting, agent work) pick
  the two to four moments where the screen says something new, `v.cut` to each (wait for its text
  or element) and `v.hold` there for 3 to 4 s, long enough for an animation on screen to play. A
  cut is hard, so it reads best between two pictures of the same page, where it looks like the
  page moved on. A spinner of a second or two is cut the same way after about half a second:
  the film shows that something loads, not how long. A page that changes on its own in under a
  second plays as it is. Do not let a caption claim a speed the cuts made.
- **A flash in the film is a bug until proven otherwise.** Look at the raw frames in
  `$VIDEO_OUT/take/frames` around it. If the dashboard draws it (a label over text, "No data"
  while something loads), fix the dashboard, not the film.
- Prefer roles and labels over CSS selectors. Use `waitFor` on what the user would see, never a
  fixed sleep, to know that a step is done.

### Traps

- **The page is not interactive right after `goto`.** A click before hydration does nothing:
  wait about two seconds, inside `v.cut`, before the first action.
- **The projects list names every project of the instance.** Record against the marketing DB, or
  hide the cards a stranger may not see with a style tag added inside the first `v.cut`.
- **A menu opened before its entries have loaded** shows a loading line. Wait for the response
  (`page.waitForResponse`) before the click, as a user who reads the dialog first would.
- **Names match more than one element.** Use `exact: true` for "New project", the role `button`
  for the selects of the setup dialog ("Repository", "Branch") and `option` for their entries.
- **The env editor** is `.k-code-editor`. Fill it as a user does: write the text to the clipboard
  and press `ControlOrMeta+V`. Use values made for the recording, never real ones.
- **A file input** opens no dialog in the film: wait for `page.waitForEvent('filechooser')`
  around the click and call `setFiles` on it.
- **A button that is disabled while something uploads or loads:** wait with
  `locator.click({ trial: true })`.
- **The pointer stays where it clicked.** When the click makes text appear under it (a paste
  into the line it clicked), `v.move` it to an empty spot of the same element before the text
  arrives.
- **A caption stays until the next one,** also across a `v.cut`. Call the next `v.say` right
  after the page changed.
- **`v.cut` inside `v.cut` records the inner wait.** Put everything a cut leaves out into one
  call.
- **An agent takes another way every time.** A moment you wait for may come with an error page
  or a reload around it. When a take that cost an agent run has such a moment, cut it in
  `take/take.json` (widen or merge the entries of `cuts`, times are seconds of the take) and
  render again, instead of recording once more. Where no wait can find the good seconds (the
  agent reloads the preview when it likes), leave that stretch out of `v.cut`, so it is recorded
  whole, and add the cuts around its best seconds afterwards.

`examples/project-setup.mjs` is the finished flow of the project setup video.

## 4. Record and render

```bash
S="$SKILL_DIR/scripts"
node "$S/take.mjs" --url "$VIDEO_URL" --flow "$VIDEO_OUT/flow.mjs" --out "$VIDEO_OUT/take"
node "$S/render.mjs" --url "$VIDEO_URL" --take "$VIDEO_OUT/take" --out "$VIDEO_OUT/film"
```

`take.mjs` plays the flow once and keeps every frame Chrome draws (its screencast, 60 a second
while something moves, 1440x900) plus the times of all moves, clicks, captions and cuts. The
film shows the window at exactly that size, so nothing is scaled. If it fails (`error` in its output,
`take/error.png`), fix the flow, put the instance back into the starting state and record again.
`render.mjs` builds `film/film.mp4` (1920x1080, 60 fps) and `film/outro.png` from the take, as
often as you like: the captions and the look are drawn inside the dashboard, so they use its
fonts and tokens. It prints the times of all captions and its warnings.

Changing a caption or a hold means a new take; moving or adding a cut does not (see Traps). A flow that changes data is recorded as
rarely as possible: get the story right on paper first.

When only the part before an agent run has to change, record that part alone and join it to the
old take. Let the flow stop at the click that starts the run, played with `trial: true` (the
example does so with `REHEARSE=1`), then:

```bash
node "$S/splice.mjs" --head "$VIDEO_OUT/head" --tail "$VIDEO_OUT/take" --from <second of that click in the old take> --out "$VIDEO_OUT/joined"
```

The page must look the same on both sides of the join, so a flow types the same values in every
take. Render `joined` like any take.

## 5. Review

Read `film/review/contact.jpg` (16 frames across the film) and every
`film/review/callout-NN.jpg` (one second into each caption) at full size. Fix and repeat until a
whole pass finds nothing:

- Every beat happened, once, in order, with its result fully drawn. No blank, half-loaded or
  error frame.
- Each caption is true to what is on screen at that moment, readable, and not cut off.
- The pointer covers no label or number, and every click lands where its effect shows.
- The first frame is the loaded page: no skeleton, no empty chart.
- Nothing private or unannounced is visible, in the window or in the site preview.
- No warning from `render.mjs` is left unexplained.

## 6. Hand back

Embed the film and the outro in the reply (`![](/abs/path/film.mp4)`), with the captions as
text, how much each cut left out, and anything you staged or assumed. The files stay
in `$VIDEO_OUT` (git-ignored): never commit them, and never post or upload them without being
asked. A GIF for a README or a pull request:

```bash
ffmpeg -i film.mp4 -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" film.gif
```
