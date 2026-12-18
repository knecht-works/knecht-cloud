import { describe, expect, it } from 'vitest'
import { sshTerminalCommand } from '#server/utils/ssh'

describe('ssh command builder', () => {
  it('builds the web-container command with identity and workdir', () => {
    expect(sshTerminalCommand({
      sshTarget: 'knecht@my-server.com',
      containerName: 'ddev-knecht-run-7-web',
      workdir: '/var/www/html',
      user: { uid: 1000, gid: 1000, user: 'samuel', home: '/home/samuel' },
    })).toBe(
      'ssh -t knecht@my-server.com docker exec -it -u 1000:1000 -w /var/www/html'
      + ' -e HOME=/home/samuel -e USER=samuel ddev-knecht-run-7-web bash -l',
    )
  })
})
