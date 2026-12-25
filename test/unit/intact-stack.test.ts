import { describe, expect, it } from 'vitest'
import { intactSince, type StackContainer } from '#server/daemon/sandbox'

const SERVICES = ['db', 'web']

function container(service: string, overrides: { status?: string, health?: string, networks?: string[], created?: string } = {}): StackContainer {
  return {
    Created: overrides.created ?? '2026-12-25T03:36:38.00009531Z',
    State: { Status: overrides.status ?? 'running', ...(overrides.health === 'none' ? {} : { Health: { Status: overrides.health ?? 'healthy' } }) },
    Config: { Labels: { 'com.docker.compose.service': service } },
    NetworkSettings: { Networks: Object.fromEntries((overrides.networks ?? ['ddev-knecht-run-7_default']).map(n => [n, {}])) },
  }
}

describe('intactSince', () => {
  it('dates a whole stack by its web container, as a start can leave an add-on as it is', () => {
    const web = container('web', { created: '2026-12-25T03:36:51.5Z' })
    expect(intactSince([...SERVICES, 'redis'], [container('redis', { health: 'none' }), web, container('db')])).toEqual(new Date('2026-12-25T03:36:51.500Z'))
  })

  it('accepts an add-on without a health check', () => {
    expect(intactSince([...SERVICES, 'redis'], [container('web'), container('db'), container('redis', { health: 'none' })])).not.toBeNull()
  })

  it.each([
    ['the database is gone', [container('web')]],
    ['the database stopped', [container('web'), container('db', { status: 'exited' })]],
    ['the database is unhealthy', [container('web'), container('db', { health: 'unhealthy' })]],
    ['a container is paused', [container('web', { status: 'paused' }), container('db')]],
    ['nothing runs', []],
    ['the start was cut short before Knecht wired the networks', [container('web', { networks: ['ddev-knecht-run-7_default', 'ddev_default'] }), container('db')]],
  ])('refuses a stack when %s', (_, containers) => {
    expect(intactSince(SERVICES, containers)).toBeNull()
  })
})
