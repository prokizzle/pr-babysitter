// Ends real processes. Each is started here, in a sandbox that names a folder of this test.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { endJob, JobNotEnded, markJob } from '../../src/sandbox/end-job.js'
import { FIND_AND_END } from '../../src/sandbox/find-and-end.js'
import { seatbeltProfile } from '../../src/sandbox/seatbelt.js'

const HOPS = join(import.meta.dirname, '../fakes/hops.pl')
const WAITS = '$| = 1; print "up\\n"; sleep 15'
const FIFTY = `use POSIX; for (1..50) { if (!fork) { POSIX::setsid(); sleep 15; exit } } ${WAITS}`

let root = ''
let children: readonly ChildProcess[] = []
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'bse-'))) })
afterEach(() => {
  for (const child of children) child.kill('SIGKILL')
  children = []
  rmSync(root, { recursive: true, force: true })
})

const start = async (profile: string | null, ...args: readonly string[]): Promise<ChildProcess> => {
  const command = ['/usr/bin/perl', ...args]
  const [program = '', ...rest] = profile === null ? command : ['/usr/bin/sandbox-exec', '-p', profile, ...command]
  const child = spawn(program, rest, { stdio: ['ignore', 'pipe', 'ignore'] })
  children = [...children, child]
  await new Promise((resolve) => child.stdout?.once('data', resolve).once('close', resolve))
  return child
}
const inJob = (closed: string): string => seatbeltProfile({ writable: [], denyRead: [closed] })
const isRunning = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null

test('all processes of the job are ended, whatever group they are in, and no other', async () => {
  const mine = markJob(join(root, 'mine'))
  const others = [
    await start(null, '-e', WAITS),
    await start(inJob(markJob(join(root, 'other')).closed), '-e', WAITS),
    // One that may read none of it, like many apps.
    await start(`(version 1)(allow default)(deny file-read* (subpath "${root}"))`, '-e', WAITS),
  ]
  const fifty = await start(inJob(mine.closed), '-e', FIFTY)
  expect(await endJob(mine)).toBeGreaterThanOrEqual(51)
  expect(await endJob(mine)).toBe(0)
  expect(isRunning(fifty)).toBe(false)
  expect(others.map(isRunning)).toEqual([true, true, true])
}, 30_000)

test('one that becomes another process all the time is ended too', async () => {
  const mine = markJob(join(root, 'mine'))
  await start(inJob(mine.closed), HOPS)
  expect(await endJob(mine)).toBeGreaterThan(0)
  expect(await endJob(mine)).toBe(0)
}, 30_000)

test('the path of the mark is enough, also when its folders were deleted', async () => {
  const child = await start(inJob(markJob(join(root, 'mine')).closed), '-e', WAITS)
  rmSync(join(root, 'mine'), { recursive: true })
  expect(await endJob(markJob(join(root, 'mine')))).toBeGreaterThanOrEqual(1)
  expect(isRunning(child)).toBe(false)
}, 30_000)

// macOS says "denied" for a folder that is not there. A mistake here would end every program of the owner, so this runs
// in a sandbox that lets no signal out.
test.each(['open', 'closed'] as const)('without the folder "%s" of the mark nothing is ended, and no end is claimed', (name) => {
  const mine = markJob(join(root, 'mine'))
  rmSync(mine[name], { recursive: true })
  const script = ['/usr/bin/osascript', '-l', 'JavaScript', '-e', FIND_AND_END, mine.open, mine.closed, '1000']
  const { status, stdout, stderr } = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny signal)', ...script], { encoding: 'utf8' })
  expect({ status, stdout }).toEqual({ status: 1, stdout: '' })
  expect(stderr).toContain('the folders of the mark tell nothing')
})

test('the end is not claimed if the look at the processes does not work', async () => {
  const mine = markJob(join(root, 'mine'))
  rmSync(mine.open, { recursive: true })
  await expect(endJob(mine)).rejects.toThrow(JobNotEnded)
}, 30_000)
