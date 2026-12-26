import { describe, expect, it } from 'vitest'
import { parseEnvText } from '#shared/utils/env'
import type { SetupGuess } from '#shared/utils/setup'
import { emptyForm, fillEnvText, formSettings, guessedForm, ownEnvVars, projectForm } from '~/utils/setup-form'

const guess = (over: Partial<SetupGuess> = {}): SetupGuess => ({
  bootCommands: { value: 'ddev composer install', sources: ['composer.json'] },
  devServer: { command: 'ddev npm run dev', port: 5173, commandSource: 'package.json', portSource: 'vite.config.js' },
  database: null,
  envExample: { file: '.env.example', vars: [{ key: 'APP_ENV', value: 'local' }, { key: 'STRIPE_SECRET', value: '' }] },
  ...over,
})
const nothingFromRepo = () => false

describe('the setup form', () => {
  it('takes over what the repo shows', () => {
    const form = guessedForm(emptyForm(), guess(), null)
    expect(form).toMatchObject({ bootCommands: 'ddev composer install', devServer: 'ddev npm run dev', previewPort: '5173' })
    expect(parseEnvText(form.envText).map(v => v.key)).toEqual(['STRIPE_SECRET', 'APP_ENV'])
  })

  it('keeps what the user typed when another branch is read', () => {
    const first = guess()
    const form = { ...guessedForm(emptyForm(), first, null), bootCommands: 'make setup' }
    form.envText = fillEnvText(form.envText, [{ key: 'STRIPE_SECRET', value: 'sk_test' }, { key: 'OWN', value: '1' }])

    const next = guessedForm(form, guess({
      bootCommands: { value: 'ddev npm ci', sources: ['package-lock.json'] },
      devServer: null,
      envExample: { file: '.env.example', vars: [{ key: 'APP_ENV', value: 'dev' }, { key: 'STRIPE_SECRET', value: '' }] },
    }), first)

    expect(next).toMatchObject({ bootCommands: 'make setup', devServer: '', previewPort: '' })
    expect(Object.fromEntries(parseEnvText(next.envText).map(v => [v.key, v.value]))).toEqual({ APP_ENV: 'dev', STRIPE_SECRET: 'sk_test', OWN: '1' })
  })

  it('tells the own values from those of the example file', () => {
    const vars = [{ key: 'APP_ENV', value: 'local' }, { key: 'STRIPE_SECRET', value: 'sk_test' }, { key: 'EMPTY', value: '' }]
    expect(ownEnvVars(vars, guess()).map(v => v.key)).toEqual(['STRIPE_SECRET'])
  })

  it('saves neither empty values nor what knecht.yaml sets', () => {
    const form = { ...guessedForm(emptyForm(), guess(), null), phpVersion: '8.3' }
    const settings = formSettings(form, key => key === 'bootCommands')
    expect(settings.envVars).toEqual([{ key: 'APP_ENV', value: 'local' }])
    expect(settings).not.toHaveProperty('bootCommands')
    expect(settings).toMatchObject({ phpVersion: '8.3', devServer: 'ddev npm run dev', previewPort: 5173 })
  })

  it('drops the port together with the dev server', () => {
    expect(formSettings({ ...emptyForm(), devServer: ' ', previewPort: '3000' }, nothingFromRepo)).toMatchObject({ devServer: null, previewPort: null })
  })

  it('goes on with the saved settings and the changes of the agent', () => {
    const form = projectForm(
      { bootCommands: 'ddev composer install', nodeVersion: '20', envVars: [{ key: 'APP_ENV', value: 'local' }] },
      guess(),
      [{ key: 'nodeVersion', from: '20', to: '22' }],
    )
    expect(form).toMatchObject({ bootCommands: 'ddev composer install', nodeVersion: '22', devServer: '' })
    expect(parseEnvText(form.envText)).toEqual([{ key: 'STRIPE_SECRET', value: '' }, { key: 'APP_ENV', value: 'local' }])
  })
})
