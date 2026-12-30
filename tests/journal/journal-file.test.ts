import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { openJournal, type Journal } from '../../src/journal/journal.js'
import { damageFile, fill } from '../fakes/damage.js'
import { event, folder, FULL, journal, merge, NOW, path, reopened, REPO, setTime, tamper } from '../fakes/journal.js'

describe('the file', () => {
  test('is for the owner only, with the files beside it', () => {
    journal().append(event())
    expect(readdirSync(folder).sort()).toEqual(['journal.db', 'journal.db-shm', 'journal.db-wal'])
    for (const name of readdirSync(folder)) expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600)
  })
  test('is closed to others when it was open to them', () => {
    writeFileSync(path, '', { mode: 0o644 })
    journal()
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })
  test('can be closed twice', () => {
    const j = journal()
    j.close()
    expect(() => j.close()).not.toThrow()
  })

  const damage: readonly (readonly [string, () => void])[] = [
    ['is no database', () => writeFileSync(path, 'garbage'.repeat(2000))],
    ['has a broken page', () => {
      const bytes = readFileSync(path)
      writeFileSync(path, bytes.fill(0xaa, 4096 + 8, 4096 * 3))
    }],
    ['is cut short', () => writeFileSync(path, readFileSync(path).subarray(0, 4096 * 2))],
    ['has an action in an unknown state', () => tamper("UPDATE actions SET state = 'odd'")],
    ['has no version', () => tamper('DELETE FROM schema_version')],
    ['has a version that makes no sense', () => tamper('UPDATE schema_version SET version = 0')],
    ['belongs to another program', () => {
      rmSync(path)
      tamper('CREATE TABLE other (a)')
    }],
  ]
  test.each(damage)('is put aside when it %s, and a new one says so', (_, spoil) => {
    const j = journal()
    j.intend(merge())
    for (let i = 0; i < 100; i += 1) j.append(event())
    j.close()
    spoil()
    const spoiled = readFileSync(path)
    setTime(NOW + 60)
    const fresh = journal()
    const aside = `${path}.corrupt-${NOW + 60}`
    expect(readFileSync(aside)).toEqual(spoiled)
    expect(fresh.since(0)).toEqual([
      {
        id: 1, at: NOW + 60, repo: '', pr: null, type: 'program.problem', actionId: null,
        reason: expect.stringContaining(aside), data: { movedTo: aside, detail: expect.any(String) },
      },
    ])
    expect(fresh.intend(merge())).toBe('new')
    expect(reopened(fresh).since(0)).toHaveLength(2)
  })
  // What a killed process leaves behind: the file and the log that was not yet merged into it.
  const kill = (j: Journal): void => {
    const files = ['', '-wal'].map((suffix) => [path + suffix, readFileSync(path + suffix)] as const)
    j.close()
    for (const [name, bytes] of files) writeFileSync(name, bytes)
  }
  test('keeps what was committed when the process is killed', () => {
    const j = journal()
    j.intend(merge())
    j.update(REPO, 5, FULL)
    kill(j)
    const after = journal()
    expect(after.intend(merge())).toBe('unfinished')
    expect(after.history(REPO, 5)).toEqual(FULL)
  })
  test('that is new does not take over the log of the damaged one', () => {
    const j = journal()
    j.intend(merge())
    kill(j)
    writeFileSync(path, 'garbage'.repeat(2000))
    const fresh = journal()
    expect(fresh.since(0).map((e) => e.type)).toEqual(['program.problem'])
    expect(fresh.intend(merge())).toBe('new')
  })
  test('of a newer version is refused and left as it is', () => {
    journal().close()
    tamper('UPDATE schema_version SET version = 99')
    const before = readFileSync(path)
    expect(() => openJournal(path)).toThrow(/version 99.*version 1.*[Uu]pdate/s)
    expect(readFileSync(path)).toEqual(before)
    expect(readdirSync(folder).filter((n) => n.includes('corrupt'))).toEqual([])
  })
  test('that cannot be opened for another reason is an error, not a new journal', () => {
    expect(() => openJournal(join(folder, 'missing', 'journal.db'))).toThrow('ENOENT')
    expect(() => openJournal(folder)).toThrow()
    expect(readdirSync(folder)).toEqual([])
  })
  test('that is damaged while it is open is told at once, and other errors are not', () => {
    const heard = vi.fn()
    const j = openJournal(path, () => NOW, heard)
    fill(j)
    expect(() => j.update('', 5, { runningJob: { kind: 'change', jobId: 5 as never } })).toThrow()
    expect(heard).not.toHaveBeenCalled()
    damageFile(path)
    expect(() => j.since(0)).toThrow(/malformed|not a database/)
    expect(() => j.transaction(() => j.append(event()))).toThrow()
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/malformed|not a database/) }))
    j.close()
  })
})
