import { existsSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { db } from '#server/db'
import { onRunLog, type RunLogChunk } from '#server/utils/live'
import { archiveRunLogs, runLogArchivePath, runLogPath } from '#server/utils/run-logs'
import { appendRunLog, deleteRun, readRunLog, runLogBytes } from '#server/stores/runs'
import { makeProject, makeRun } from '../helpers/db'

describe('run log stream', () => {
  it('announces each append with its byte offset', () => {
    const run = makeRun(makeProject(), [])
    const chunks: RunLogChunk[] = []
    const off = onRunLog(run.id, c => chunks.push(c))
    appendRunLog(run.id, 'größe\n')
    appendRunLog(run.id, 'ok\n')
    off()
    expect(chunks).toEqual([{ text: 'größe\n', end: 8 }, { text: 'ok\n', end: 11 }])
  })

  it('ignores appends for a missing run', () => {
    const chunks: RunLogChunk[] = []
    const off = onRunLog(999_999, c => chunks.push(c))
    appendRunLog(999_999, 'lost\n')
    off()
    expect(chunks).toEqual([])
    expect(existsSync(runLogPath(999_999))).toBe(false)
  })

  it('resumes from a byte offset and slices ranges without losing or repeating text', () => {
    const run = makeRun(makeProject(), [])
    appendRunLog(run.id, 'größe\n')
    appendRunLog(run.id, 'ok\n')
    expect(readRunLog(run.id, 0)).toEqual({ text: 'größe\nok\n', end: 11 })
    expect(readRunLog(run.id, 0, 8)).toEqual({ text: 'größe\n', end: 11 })
    expect(readRunLog(run.id, 8)).toEqual({ text: 'ok\n', end: 11 })
    expect(readRunLog(run.id, 11)).toEqual({ text: '', end: 11 })
  })

  it('reads a run that has not logged anything yet', () => {
    const run = makeRun(makeProject(), [])
    expect(readRunLog(run.id, 0)).toEqual({ text: '', end: 0 })
    expect(runLogBytes(run.id)).toBe(0)
  })

  it('appends logs to disk without growing the SQLite WAL', () => {
    const run = makeRun(makeProject(), [])
    appendRunLog(run.id, 'x'.repeat(250_000))
    db.$client.pragma('wal_checkpoint(TRUNCATE)')
    for (let i = 0; i < 40; i++) appendRunLog(run.id, 'chunk\n')
    const walSize = statSync(`${process.env.KNECHT_DB_PATH}-wal`, { throwIfNoEntry: false })?.size ?? 0
    expect(walSize).toBe(0)
    expect(runLogBytes(run.id)).toBe(250_000 + 40 * 6)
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

  it('removes plain and archived log files when deleting a run', async () => {
    const plain = makeRun(makeProject(), [])
    const archived = makeRun(makeProject(), [])
    appendRunLog(plain.id, 'plain\n')
    appendRunLog(archived.id, 'archived\n')
    await archiveRunLogs([archived.id])

    deleteRun(plain.id)
    deleteRun(archived.id)
    expect(existsSync(runLogPath(plain.id))).toBe(false)
    expect(existsSync(runLogArchivePath(archived.id))).toBe(false)
  })

  it('caps the retained WAL size via journal_size_limit', () => {
    expect(db.$client.pragma('journal_size_limit', { simple: true })).toBe(64 * 1024 * 1024)
  })
})
