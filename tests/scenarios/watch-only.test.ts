// A repo that is only watched: the agents work, but nothing leaves this computer.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { expect, test } from 'vitest'
import { renderStatus } from '../../src/cli/render.js'
import { APP } from '../fakes/engine.js'
import { writer } from '../fakes/facts.js'
import type { Ci } from '../fakes/git-forge.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, changing, diagnosing, type Story } from '../fakes/story.js'

const A = 'src/a.ts'
const fixed = { [A]: 'export const a = 2\n' }
const ci: Ci = (file) => ({ test: file(A)?.includes('= 2') === true ? 'passed' : 'failed' })
const commitsIn = (tree: string, base: string) =>
  execFileSync('git', ['log', '--reverse', '--format=%s', `${base}..HEAD`], { cwd: tree, encoding: 'utf8' }).trim().split('\n')


// Until the fix is made and would be pushed. `writes` is all that was asked of the forge and that others could see.
const watched = async () => {
  const s = await aStory({ ci })
  let writes: readonly string[] = []
  const forge: Story['forge'] = {
    ...s.forge,
    act: async (p) => { writes = [...writes, p.action.type]; return s.forge.act(p) },
    workspace: async (p) => {
      if (p.op === 'push') writes = [...writes, p.op]
      return s.forge.workspace(p)
    },
  }
  s.w.config.saveRepos([s.w.watched(APP, { mode: 'watch-only' })])
  s.agents.usually('diagnose_ci', diagnosing())
  s.agents.usually('change', changing({ files: fixed, message: 'fix: count to 2' }))
  await s.start({ forge })
  await s.passes(3)
  const head = s.fake.factsOf(APP, 7).headSha
  return { ...s, head, tree: mustHave(s.history().workspace?.path, 'the worktree'), writes: () => writes }
}

test('a fix ends at would.push, and its commits stay in the worktree', async () => {
  const s = await watched()
  expect(s.jobs()).toEqual(['diagnose_ci', 'change', 'review_change'])
  expect(s.events('would.push')).toHaveLength(1)
  expect(commitsIn(s.tree, s.head)).toEqual(['fix: count to 2'])
  await s.passes(60)
  // It is said once, no agent works again, and the owner can still look at the commits.
  expect(s.events('would.push')).toHaveLength(1)
  expect(s.jobs()).toHaveLength(3)
  expect(commitsIn(s.tree, s.head)).toEqual(['fix: count to 2'])
  expect(s.line()).toContain('only watched, would now do: push')
  expect(s.writes()).toEqual([])
  expect(s.happened()).toEqual([])
  expect(s.git.log(7)).toEqual(['feat: change 7'])
})

test('the worktree goes when the PR changes, and the next fix is made from the new head', async () => {
  const s = await watched()
  await s.pushes('olga', { 'src/c.ts': 'c\n' }, 'feat: c')
  await s.passes(4)
  expect(existsSync(s.tree)).toBe(false)
  const next = mustHave(s.history().workspace?.path, 'the next worktree')
  expect(s.w.worktrees()).toHaveLength(1)
  expect(commitsIn(next, s.fake.factsOf(APP, 7).headSha)).toEqual(['fix: count to 2'])
  expect(s.events('would.push')).toHaveLength(2)
  expect(s.writes()).toEqual([])
})

test('the worktree goes when something else about the PR changes, such as a new comment', async () => {
  const s = await watched()
  s.says(writer('olga'), 'Nice.', { id: 'issue-1' })
  await s.passes(4)
  expect(existsSync(s.tree)).toBe(false)
  expect(s.writes()).toEqual([])
})

test('the worktree goes when the PR is closed', async () => {
  const s = await watched()
  s.fake.change(APP, 7, { state: 'closed' })
  await s.passes(2)
  expect(existsSync(s.tree)).toBe(false)
  expect(s.w.worktrees()).toEqual([])
  expect(s.writes()).toEqual([])
})

test('status shows that the repo is only watched', async () => {
  const s = await watched()
  const status = { ...mustHave(s.engine(), 'the engine').status(), problem: null }
  expect(renderStatus(status, s.w.time.clock.now())).toMatch(/^app .*watch-only$/m)
})
