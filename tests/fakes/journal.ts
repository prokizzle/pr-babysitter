// A journal in a temporary folder of its own for every test.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach } from 'vitest'
import type { JournalEvent, PrHistory } from '../../src/core/history.js'
import { openJournal, type Intent, type Journal } from '../../src/journal/journal.js'

export const REPO = 'a/app'
export const NOW = 1_800_000_000_000

export let folder: string
export let path: string
let open: readonly Journal[]
let time: number

export const setTime = (at: number) => {
  time = at
}

export const journal = (): Journal => {
  const opened = openJournal(path, () => time)
  open = [...open, opened]
  return opened
}
export const reopened = (old: Journal): Journal => {
  old.close()
  return journal()
}
// Changes the file as a disk fault or another program would.
export const tamper = (sql: string, ...values: readonly (string | number)[]) => {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA ignore_check_constraints = ON')
  db.prepare(sql).run(...values)
  db.close()
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'babysit-journal-'))
  path = join(folder, 'journal.db')
  open = []
  time = NOW
})
afterEach(() => {
  for (const j of open) j.close()
  rmSync(folder, { recursive: true })
})

export const event = (over: Partial<Omit<JournalEvent, 'id'>> = {}): Omit<JournalEvent, 'id'> => ({
  at: NOW, repo: REPO, pr: 5, type: 'pr.seen', actionId: null, reason: 'it is new', data: null, ...over,
})
export const merge = (over: Partial<Intent> = {}): Intent => ({
  id: 'merge-1', repo: REPO, pr: 5, type: 'merge', reason: 'all is green', data: { method: 'squash' }, ...over,
})
export const OK = { ok: true, detail: 'merged' }

export const FULL: PrHistory = {
  last: { signature: 's', headSha: 'h', baseBranch: 'main', outcome: 'blocked', unresolved: -1, retryAt: NOW },
  seenBefore: true,
  headSeen: { sha: 'h', at: NOW },
  baseSeen: { branch: 'main', isRefreshed: true },
  judgedHead: { sha: 'h', patchId: 'x' },
  readings: [{ commentId: 'c1', version: 'v', kind: 'hold', quote: 'wait', settles: ['c0'], waitsForPr: 4 }],
  ours: new Set(['c2']),
  handled: new Map([['c1', 'v1'], ['c3', 'v3']]),
  settledByProgram: new Map([['c4', 'v4']]),
  resolvedOnce: new Set(['t1']),
  ourArmings: new Set([NOW, NOW + 1]),
  armingUnfinished: true,
  lastDisarmId: 'd1',
  queuedHead: 'h',
  ourPushes: new Set(['h']),
  attempts: new Map([['ci:test', 2]]),
  results: new Map([['r1', { kind: 'diagnose_ci', output: { fix: ['a', null, 1.5] } }]]),
  runningJob: { kind: 'change', jobId: 'j1' },
  workspace: { path: '/w', headSha: 'h', baseBranch: 'main', gitFile: 'gitdir: /x', gitLinks: new Map([['commondir', 'd1']]), gitState: new Map([['HEAD', 'd2']]), isSpent: false },
  refreshed: { headSha: 'h', baseSha: 'b', status: 'conflicts', detail: 'a.ts', retryAt: null, stopped: { at: 'c5', onto: 'b', files: ['a.ts'] } },
  work: {
    id: 'w1', problem: 'p', job: 'refactor', headSha: 'h', state: 'returned', needsAnswer: true, output: { commits: [] },
    then: { kind: 'change', problem: 'p', tier: 'mid', input: { a: 1 }, vendor: 'any', attempt: 1 },
  },
  hardCalls: [{
    id: 'k1', subject: null, situation: 'semantic_conflict', problem: 'p', facts: 'f', state: 'open',
    rounds: [{
      choice: 'a', reason: 'r', alternatives: ['b'], confidence: 'high', cannotFix: false, proceed: null,
      verdict: { agrees: false, reason: 'no' },
    }],
  }],
  questions: [{
    id: 'q1', subject: 's', situation: 'weakened_check', problem: 'p', text: 't', proposal: null, patchId: 'x', headSha: 'h',
    canBeAlways: false, state: 'answered', answer: { choice: 'instead', text: 'do b', scope: 'once', mode: null },
  }],
}
