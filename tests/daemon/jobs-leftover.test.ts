// A process that an agent's command started can leave its process group. This has a real one, in the sandbox that the
// agent would use.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { afterEach, expect, test } from 'vitest'
import { commitWork } from '../../src/daemon/commit.js'
import { seatbeltProfile } from '../../src/sandbox/seatbelt.js'
import { ANSWERS, answered } from '../fakes/agent.js'
import { jobsWorld } from '../fakes/jobs.js'
import { endLeftover } from '../fakes/leftover.js'
import { isAlive } from '../fakes/plugin-host.js'

const SCRIPT = join(import.meta.dirname, '../fakes/outlives.pl')
let left: readonly { readonly pid: number; readonly tree: string }[] = []
afterEach(() => {
  for (const { pid, tree } of left) endLeftover(pid, tree)
  left = []
})

test('it is ended before the job gives its result, so that what is committed is what the agent left', async () => {
  const w = jobsWorld()
  const { tree, gitFile } = w.w
  mkdirSync(join(tree, 'build'))
  w.agents.answerNext(async ({ cwd, denyRead, extraWritable }) => {
    writeFileSync(join(cwd, 'src/a.ts'), 'by the agent\n')
    const profile = seatbeltProfile({ writable: [cwd, ...extraWritable], denyRead })
    execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/perl', SCRIPT, cwd, 'later'], { stdio: 'ignore' })
    return answered(ANSWERS.change)
  })
  const outcome = await w.run('change')
  const pid = Number(readFileSync(join(tree, 'build/pid'), 'utf8'))
  left = [{ pid, tree }]
  expect(outcome).toMatchObject({ is: 'done' })
  expect(isAlive(pid)).toBe(false)
  writeFileSync(join(tree, 'build/go'), '')
  await wait(300)
  expect(await commitWork(tree, gitFile, [{ message: 'fix: a', paths: ['src/a.ts'] }])).toMatchObject({ status: 'done' })
  expect(w.w.git('show', 'HEAD:src/a.ts')).toBe('by the agent')
  expect(existsSync(w.w.mark)).toBe(false)
}, 30_000)
