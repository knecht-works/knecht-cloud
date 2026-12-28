import { describe, expect, it } from 'vitest'
import { envVarsToText } from '#shared/utils/env'
import { suggestEnvVars } from '#server/utils/env-example'

const suggest = (files: Record<string, string>) => envVarsToText(suggestEnvVars(path => files[path] ?? null)).split('\n')

describe('suggestEnvVars', () => {
  it('brings the values of the example file and lists what is still missing first', () => {
    expect(suggest({ '.env.example': 'APP_ENV=dev\n# the shop\nSTRIPE_SECRET=\nSITE_URL=https://shop.ddev.site\nMAPS_KEY=' }))
      .toEqual(['STRIPE_SECRET=', 'MAPS_KEY=', 'APP_ENV=dev', 'SITE_URL=https://shop.ddev.site'])
  })

  it('leaves out the database of the developer\'s machine with its login', () => {
    expect(suggest({ '.env.example': 'CRAFT_DB_SERVER=127.0.0.1\nCRAFT_DB_USER=root\nCRAFT_DB_PASSWORD=\nCRAFT_SECURITY_KEY=' }))
      .toEqual(['CRAFT_SECURITY_KEY='])
    expect(suggest({ '.env.example': 'DATABASE_URL=mysql://root:root@localhost/shop\nPOSTGRES_URL=postgresql://***\nAPP_ENV=dev' }))
      .toEqual(['APP_ENV=dev'])
  })

  it('keeps a database that is written for the container', () => {
    expect(suggest({ '.env.example': 'DB_SERVER=db\nDB_USER=db' })).toEqual(['DB_SERVER=db', 'DB_USER=db'])
    expect(suggest({ '.env.example': 'DATABASE_URL=mysql://db:db@db:3306/db' })).toEqual(['DATABASE_URL=mysql://db:db@db:3306/db'])
    expect(suggest({ '.env.example': 'DATABASE_URL=file:./dev.db' })).toEqual(['DATABASE_URL=file:./dev.db'])
  })

  it('leaves out addresses on the developer\'s machine', () => {
    expect(suggest({ '.env.example': 'APP_URL=http://localhost:8000\nREDIS_HOST=127.0.0.1\nAPP_NAME=Shop' })).toEqual(['APP_NAME=Shop'])
  })

  it('prefers the example for development and suggests nothing without one', () => {
    expect(suggest({ '.env.example.dev': 'APP_ENV=dev', '.env.example': 'APP_ENV=production' })).toEqual(['APP_ENV=dev'])
    expect(suggestEnvVars(path => path === '.env' ? 'SECRET=x' : null)).toEqual([])
  })
})
