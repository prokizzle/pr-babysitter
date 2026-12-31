// The git data of a worktree is not as the program left it when it looks at the work of an agent.
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { writer } from '../fakes/facts.js'
import { aStory, changing, deciding, diagnosing, type Story } from '../fakes/story.js'

const A = 'src/a.ts'
const COMMITS = 'git commit -q --allow-empty -m mine'
const good = (n: number) => changing({ files: { [A]: `export const a = ${n}\n` }, items: { 'issue-1': ['fixed', 'Done.'] } })
const asked = async (settings: string): Promise<Story> => {
  const s = await aStory({ settings })
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.usually('change', good(2))
  s.agents.usually('decide', deciding('use 2'))
  return s
}
const count = (s: Story, kind: string) => s.jobs().filter((k) => k === kind).length

test('a check command that commits uses up the attempts, and then the PR is blocked and names it', async () => {
  const s = await asked(`[defaults]\nsandbox = false\ncheck_command = "${COMMITS}"\n`)
  await s.start()
  await s.passes(30)
  // Two, and two more after a decision, as for any other failure. Each began in a new worktree.
  expect(count(s, 'change')).toBe(4)
  const prompts = s.agents.asked().filter(({ run }) => run.writable).map(({ run }) => run.prompt)
  expect(prompts[1]).toContain(COMMITS)
  expect(s.events('work.failed')).toHaveLength(4)
  for (const { reason } of s.events('work.failed')) {
    expect(reason).toContain(`the check command changed the git data of the worktree (${COMMITS})`)
    expect(reason).toMatch(/\/HEAD/)
  }
  expect(s.happened()).toEqual([])
  expect(s.w.worktrees()).toEqual([])
  expect(s.history()).toMatchObject({ work: null, workspace: null })
  expect(s.line()).toMatch(/^blocked: .*the check command changed the git data/)
  expect(s.engine()?.status()).toMatchObject({ repos: [{ needYou: 1, prs: [{ stuck: 'blocked' }] }] })
  expect(s.events('pr.blocked')).toHaveLength(1)
})

test('a refactor that it spoils counts as an attempt too, and does not run for ever', async () => {
  const s = await aStory({ settings: `[defaults]\nsandbox = false\ncheck_command = "${COMMITS}"\n`, ci: () => ({ test: 'failed' }) })
  s.agents.usually('diagnose_ci', diagnosing({ needsRefactor: true }))
  s.agents.usually('decide', deciding('write 2'))
  s.agents.usually('refactor', changing({ files: { [A]: 'export const b = 1\n' } }))
  s.agents.usually('change', good(2))
  await s.start()
  await s.passes(30)
  expect(s.jobs()).toEqual(['diagnose_ci', 'refactor', 'refactor', 'decide', 'check_decision', 'change', 'change'])
  expect(s.happened()).toEqual([])
  expect(s.line()).toContain('the check command changed the git data')
})

// Plants it between the end of the job and the look at its work.
const plantOnce = (s: Story, checkFolder: string | null = null): void => {
  const { update } = s.journal
  let isPlanted = false
  vi.spyOn(s.journal, 'update').mockImplementation((repo, pr, patch) => {
    update(repo, pr, patch)
    const { workspace: tree, work } = s.history()
    if (isPlanted || patch.work?.state !== 'returned' || tree === null || work === null) return
    isPlanted = true
    update(repo, pr, { work: { ...work, output: { ...Object(work.output), checkFolder } } })
    appendFileSync(join(readFileSync(join(tree.path, '.git'), 'utf8').replace('gitdir: ', '').trim(), 'MERGE_HEAD'), `${tree.headSha}\n`)
  })
}

test('a change that somebody else makes once costs one attempt, and the next one is pushed', async () => {
  const s = await asked('[defaults]\nsandbox = false\n')
  plantOnce(s)
  await s.start()
  await s.passes(12)
  expect(s.events('work.failed')).toMatchObject([{ reason: expect.stringContaining('MERGE_HEAD') }])
  expect(s.events('work.failed')[0]?.reason).not.toContain('check command')
  expect(count(s, 'change')).toBe(2)
  expect(s.happened()).toEqual(['push fix: repair it', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  expect(s.w.worktrees()).toEqual([])
})

test('the check command is named also if the program ended while it ran', async () => {
  const s = await asked('[defaults]\nsandbox = false\ncheck_command = "true"\n')
  plantOnce(s, '/gone/not-a-folder-of-a-check')
  await s.start()
  await s.passes(12)
  expect(s.events('work.failed')).toMatchObject([{ reason: expect.stringMatching(/^the check command changed .* \(true\): .*MERGE_HEAD/) }])
  expect(s.happened()).toContain('push fix: repair it')
})
