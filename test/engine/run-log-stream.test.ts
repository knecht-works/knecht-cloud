import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { onRunLog, type RunLogChunk } from '#server/utils/live'
import { archiveRunLogs, runLogArchivePath, runLogPath } from '#server/utils/run-logs'
import { appendRunLog, readRunLog, runLogBytes } from '#server/stores/runs'
import { makeProject, makeRun } from '../helpers/db'

describe('run log stream', () => {
  it('ignores appends for a missing run', () => {
    const chunks: RunLogChunk[] = []
    const off = onRunLog(999_999, c => chunks.push(c))
    appendRunLog(999_999, 'lost\n')
    off()
    expect(chunks).toEqual([])
    expect(existsSync(runLogPath(999_999))).toBe(false)
  })

  it('archives run logs as gzip, keeps them readable, and unpacks transparently on append', async () => {
    const run = makeRun(makeProject(), [])
    appendRunLog(run.id, 'größe\n')
    appendRunLog(run.id, 'line two\n')

    await archiveRunLogs([run.id])
    expect(existsSync(runLogPath(run.id))).toBe(false)
    expect(existsSync(runLogArchivePath(run.id))).toBe(true)
    expect(runLogBytes(run.id)).toBe(17)
    expect(readRunLog(run.id, 0)).toEqual({ text: 'größe\nline two\n', end: 17 })
    expect(readRunLog(run.id, 8, 17)).toEqual({ text: 'line two\n', end: 17 })

    appendRunLog(run.id, 'after\n')
    expect(existsSync(runLogPath(run.id))).toBe(true)
    expect(existsSync(runLogArchivePath(run.id))).toBe(false)
    expect(readRunLog(run.id, 0)).toEqual({ text: 'größe\nline two\nafter\n', end: 23 })
  })
})
