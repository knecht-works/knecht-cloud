import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const DUMP = resolve('../europa-museum/seed.sql')
// Made up for the film, so no real key is on screen, and the same in every take, so two takes can be joined.
const ENV = `APP_KEY=base64:${createHash('sha256').update('feature-video').digest('base64')}\nAPP_DEBUG=true\n`

// Recorded against the marketing DB, so the projects list shows parody names.
export default async ({ page, v }) => {
  const dialog = page.getByRole('dialog')
  await v.cut(async () => {
    await page.goto('/projects')
    await page.waitForTimeout(2000)
  })

  v.say('Pick the repository and branch', 'Knecht reads which settings it needs')
  const repos = page.waitForResponse(res => res.url().includes('/api/github/repos'))
  await v.click(page.getByRole('button', { name: 'New project', exact: true }), { hold: 700 })
  await v.cut(() => repos)
  await v.click(dialog.getByRole('button', { name: 'Repository' }), { hold: 300 })
  await page.keyboard.type('europa', { delay: 90 })
  await v.hold(500)
  // Whoever knows the branch picks it right away, without waiting for the first one to be read.
  const branches = page.waitForResponse(res => res.url().includes('/branches'))
  await v.click(page.getByRole('option', { name: /europa-museum/ }), { hold: 0 })
  await branches
  await v.click(dialog.getByRole('button', { name: 'Branch' }), { hold: 400 })
  await v.click(page.getByRole('option', { name: '6.x', exact: true }), { hold: 600 })
  // Reading takes seconds, and the film shows that it happens, not how long. The label goes away
  // between the two branches, so it has to stay away.
  const reading = dialog.getByText('Reading the repository')
  await v.cut(async () => {
    do await reading.waitFor({ state: 'hidden', timeout: 60_000 })
    while (await page.waitForTimeout(500).then(() => reading.isVisible()))
  })
  await v.hold(1000)

  v.say('Paste your local .env', 'the values fill the variables found')
  // The paste fills the first line, so that is where the click goes.
  const editor = dialog.locator('.k-code-editor')
  await v.click(editor, { hold: 300, position: { x: 90, y: 19 } })
  // Off the lines the paste changes, or the pointer covers what the viewer should read.
  await v.move(editor, { x: 300, y: 150 })
  await page.evaluate(text => navigator.clipboard.writeText(text), ENV)
  await v.press('ControlOrMeta+V', { hold: 3500 })
  v.say('Add a database dump', 'sessions start with this data')
  const chooser = page.waitForEvent('filechooser')
  await v.click(dialog.getByRole('button', { name: 'Choose dump' }), { hold: 0 })
  await (await chooser).setFiles(DUMP)
  // The row that takes the place of the button has buttons of its own under the pointer.
  await v.move(dialog.getByText('seed.sql'), { x: 150, y: 95 })
  const setUp = dialog.getByRole('button', { name: 'Set up project' })
  await setUp.click({ trial: true, timeout: 120_000 })
  // All three steps are done: the result of this beat.
  await v.hold(3300)

  v.say('Knecht starts the containers', 'and builds until the site loads')
  // The setup is a real agent run: a rehearsal plays the click and stops there.
  await v.click(setUp, { hold: 0, trial: !!process.env.REHEARSE })
  if (process.env.REHEARSE) return
  const failed = page.getByRole('button', { name: 'Try again' })
  // The setup takes minutes: the film shows its turning points and leaves out the work between them.
  const skipTo = (moment, settle = 0) => v.cut(async () => {
    await moment.or(failed).first().waitFor({ timeout: 1_500_000 })
    if (await failed.isVisible()) throw new Error('the setup stopped without a result')
    await page.waitForTimeout(settle)
  })
  await page.getByText('Setting up your project').waitFor()
  await v.hold(4500)
  // An error page on the way there has a heading too.
  await skipTo(page.frameLocator('iframe').locator('h1', { hasText: 'Museum' }))
  // Between the two boots the agent reloads the preview when it likes, so no wait finds the
  // seconds in which the site stands still. This stretch is recorded whole: afterwards, cut
  // everything but those seconds in take.json.
  const again = page.getByText('Booting from a fresh checkout', { exact: true })
  await again.or(failed).first().waitFor({ timeout: 1_500_000 })
  if (await failed.isVisible()) throw new Error('the setup stopped without a result')

  // The second boot starts from nothing, as every new session will.
  v.say('Second boot, from a fresh checkout', 'the way every new session starts')
  await v.hold(4000)
  await skipTo(page.getByText('Booted from a fresh checkout', { exact: true }), 1500)
  await v.hold(3000)
  // The preview loads once more when the setup ends, which would flicker in the result.
  await skipTo(page.getByRole('button', { name: 'Finish setup' }), 3500)

  v.say('The site loads after the fresh boot', 'finish to save the boot commands')
  await v.hold(3000)
  // The guide closes and the project page takes its place: the film ends there.
  await v.click(page.getByRole('button', { name: 'Finish setup' }), { hold: 2500 })

  v.outro()
}
