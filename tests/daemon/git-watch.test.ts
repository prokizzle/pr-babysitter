// The git data of a worktree over the whole way of a repair: a job, its commits, the check command and the push.
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { AgentRun } from '../../src/core/ports.js'
import { answered, ANSWERS } from '../fakes/agent.js'
import { jobsWorld } from '../fakes/jobs.js'
import { aStory, changing } from '../fakes/story.js'

const A = 'src/a.ts'
const dataOf = (tree: string) => readFileSync(join(tree, '.git'), 'utf8').replace('gitdir: ', '').trim()

test('no job may write in the git folder of the clone, to which its worktree belongs', async () => {
  const w = jobsWorld()
  for (const kind of ['change', 'decide', 'read_comments'] as const) await w.run(kind)
  const common = join(w.w.clone, '.git')
  // The last one has no worktree.
  expect(w.agents.asked().map(({ run }) => run.denyWrite)).toEqual([[common], [common], []])
})

test('a job that changes the git data of its worktree has failed, and its worktree is thrown away', async () => {
  const w = jobsWorld()
  w.agents.answerNext(async ({ cwd }) => {
    writeFileSync(join(dataOf(cwd), 'MERGE_HEAD'), `${w.w.start}\n`)
    return answered(ANSWERS.change)
  })
  expect(await w.run('change')).toMatchObject({ is: 'failed', why: 'worktree', detail: expect.stringContaining('MERGE_HEAD'), isWorktreeGone: true })
})

const conflicting = async (settings?: string) => {
  const s = await aStory({ ...(settings === undefined ? {} : { settings }), files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  const mark = join(s.w.watched().path, '../it-ran')
  const program = join(s.w.watched().path, '../program.sh')
  writeFileSync(program, `#!/bin/sh\ntouch '${mark}'\n`)
  chmodSync(program, 0o755)
  return { s, mark, program }
}

test('what a job adds to its rebase is never run, and the next job begins in a new worktree', async () => {
  const { s, mark, program } = await conflicting()
  const good = changing({ files: { [A]: 'of both\n' } })
  let trees: readonly string[] = []
  s.agents.willDo('change', async (run: AgentRun) => {
    trees = [...trees, run.cwd]
    appendFileSync(join(dataOf(run.cwd), 'rebase-merge/git-rebase-todo'), `exec '${program}'\n`)
    return good(run)
  }, async (run: AgentRun) => {
    trees = [...trees, run.cwd]
    return good(run)
  })
  await s.start()
  await s.passes(5)
  expect(existsSync(mark)).toBe(false)
  expect(new Set(trees).size).toBe(2)
  expect(s.git.file(7, A)).toBe('of both\n')
  expect(s.happened()[0]).toBe('push a rebase')
})

test('what comes after a job is found too, before git goes on with the rebase', async () => {
  const { s, mark, program } = await conflicting()
  const good = changing({ files: { [A]: 'of both\n' } })
  s.agents.willDo('change', good, good)
  const { update } = s.journal
  let isPlanted = false
  // Between the end of the job and the look at its work.
  vi.spyOn(s.journal, 'update').mockImplementation((repo, pr, patch) => {
    update(repo, pr, patch)
    const tree = s.history().workspace
    if (isPlanted || patch.work?.state !== 'returned' || tree === null) return
    isPlanted = true
    appendFileSync(join(dataOf(tree.path), 'rebase-merge/git-rebase-todo'), `exec '${program}'\n`)
  })
  await s.start()
  await s.passes(5)
  expect(isPlanted).toBe(true)
  expect(existsSync(mark)).toBe(false)
  expect(s.events('work.failed')[0]?.reason).toContain('git-rebase-todo')
})

test('what a check command without a sandbox changes there is found', async () => {
  const command = 'echo x > "$(git rev-parse --absolute-git-dir)/MERGE_HEAD"'
  const { s } = await conflicting(`[defaults]\nsandbox = false\ncheck_command = '${command}'\n`)
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(1)
  expect(s.events('work.failed')[0]?.reason).toContain('MERGE_HEAD')
  expect(s.happened()).toEqual([])
})
