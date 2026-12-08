import { describe, expect, it } from 'vitest'
import { parseHostContainers } from '#server/daemon/system'

describe('parseHostContainers', () => {
  it('reads the name and status of each container', () => {
    const stdout = [
      'knecht-registry\trunning\tUp 2 hours',
      'knecht-cloud-knecht-1\trunning\tUp 2 hours (healthy)',
      'ddev-router\trunning\tUp 3 seconds (health: starting)',
      'ddev-site-db\trunning\tUp 5 minutes (unhealthy)',
      'looping\trestarting\tRestarting (1) 4 seconds ago',
      'frozen\tpaused\tUp 2 hours (Paused)',
      '',
    ].join('\n')

    expect(parseHostContainers(stdout)).toEqual([
      { name: 'knecht-registry', status: 'running' },
      { name: 'knecht-cloud-knecht-1', status: 'healthy' },
      { name: 'ddev-router', status: 'starting' },
      { name: 'ddev-site-db', status: 'unhealthy' },
      { name: 'looping', status: 'restarting' },
      { name: 'frozen', status: 'paused' },
    ])
  })

  it('returns nothing for empty output', () => {
    expect(parseHostContainers('')).toEqual([])
  })
})
