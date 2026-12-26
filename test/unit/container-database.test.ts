import { describe, expect, it } from 'vitest'
import { envVarsToText, parseEnvText } from '#shared/utils/env'
import type { DdevDatabase } from '#shared/utils/env-spec'
import { withContainerDatabase } from '#shared/utils/container-database'

const apply = (text: string, database: DdevDatabase | null) => envVarsToText(withContainerDatabase(parseEnvText(text), database)).split('\n')

describe('withContainerDatabase', () => {
  it('changes nothing without a database', () => {
    expect(apply('DB_CONNECTION=sqlite\nDATABASE_URL=file:./dev.db', null)).toEqual(['DB_CONNECTION=sqlite', 'DATABASE_URL=file:./dev.db'])
  })

  it('points a connection URL at the container', () => {
    expect(apply('DATABASE_URL="postgresql://postgres:pw@localhost:5432/app?schema=public&sslmode=require"', 'postgres:17')).toEqual(['DATABASE_URL=postgresql://db:db@db:5432/db?schema=public'])
    expect(apply('DATABASE_URL=postgres://a:b@c/d\nDIRECT_URL=postgres://a:b@c/d', 'mysql:8.4')).toEqual(['DATABASE_URL=mysql://db:db@db:3306/db', 'DIRECT_URL=mysql://db:db@db:3306/db'])
    expect(apply('DATABASE_URL=', 'mariadb:11.8')).toEqual(['DATABASE_URL=mysql://db:db@db:3306/db'])
  })

  it('leaves the empty DB_URL alone, which Laravel would read before DB_HOST', () => {
    expect(apply('DB_URL=', 'mysql:8.4')).toEqual(['DB_URL='])
  })

  it('follows the database the user chooses, both ways', () => {
    const laravel = 'DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nDB_PORT=3306\nDB_DATABASE=laravel\nDB_USERNAME=root\nDB_PASSWORD='
    const postgres = apply(laravel, 'postgres:17')
    expect(postgres).toEqual(['DB_CONNECTION=pgsql', 'DB_HOST=db', 'DB_PORT=5432', 'DB_DATABASE=db', 'DB_USERNAME=db', 'DB_PASSWORD=db'])
    expect(apply(postgres.join('\n'), 'mysql:8.4')).toEqual(['DB_CONNECTION=mysql', 'DB_HOST=db', 'DB_PORT=3306', 'DB_DATABASE=db', 'DB_USERNAME=db', 'DB_PASSWORD=db'])
  })

  it('adds what an example leaves commented out', () => {
    expect(apply('DB_CONNECTION=sqlite\n# DB_HOST=127.0.0.1\nSESSION_DRIVER=file', 'mariadb:11.8'))
      .toEqual(['DB_CONNECTION=mysql', 'DB_HOST=db', 'DB_PORT=3306', 'DB_DATABASE=db', 'DB_USERNAME=db', 'DB_PASSWORD=db', 'SESSION_DRIVER=file'])
    expect(apply('DB_NAME=database_name\nDB_USER=database_user\nDB_PASSWORD=database_password', 'mysql:8.4'))
      .toEqual(['DB_NAME=db', 'DB_USER=db', 'DB_PASSWORD=db', 'DB_HOST=db'])
  })

  it('maps the names Craft and the database images use', () => {
    expect(apply('CRAFT_DB_DRIVER=mysql\nCRAFT_DB_SERVER=127.0.0.1\nCRAFT_DB_PORT=3306\nCRAFT_DB_DATABASE=\nCRAFT_DB_USER=root\nCRAFT_DB_PASSWORD=\nCRAFT_DB_SCHEMA=public\nCRAFT_DB_TABLE_PREFIX=', 'postgres:17'))
      .toEqual(['CRAFT_DB_DRIVER=pgsql', 'CRAFT_DB_SERVER=db', 'CRAFT_DB_PORT=5432', 'CRAFT_DB_DATABASE=db', 'CRAFT_DB_USER=db', 'CRAFT_DB_PASSWORD=db', 'CRAFT_DB_SCHEMA=public', 'CRAFT_DB_TABLE_PREFIX='])
    expect(apply('POSTGRES_USER=app\nPGHOST=localhost\nMYSQL_USER=app\nMYSQL_ROOT_PASSWORD=x', 'postgres:17')).toEqual(['POSTGRES_USER=db', 'PGHOST=db', 'MYSQL_USER=app', 'MYSQL_ROOT_PASSWORD=x'])
  })

  it('leaves other services and databases it does not run alone', () => {
    const others = 'REDIS_HOST=127.0.0.1\nMAIL_HOST=localhost\nDATABASE_URI=mongodb://localhost/app\nHUB_DATABASE_URL=postgresql://a:b@c/hub'
    expect(apply(others, 'postgres:17')).toEqual(others.split('\n'))
    expect(apply('DB_CONNECTION=mongodb\nDB_HOST=localhost', 'mysql:8.4')).toEqual(['DB_CONNECTION=mongodb', 'DB_HOST=localhost'])
  })
})
