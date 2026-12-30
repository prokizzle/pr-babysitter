// The commands to see and answer questions, as a person types them, against the whole program with the fake forge.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import type { Question } from '../../src/core/history.js'
import { openJournal } from '../../src/journal/journal.js'
import { aHardCall, aQuestion, aRound, aWork, aWorkspace } from '../fakes/decide.js'
import { aBabysit, aHome, command, inTerminal } from '../fakes/babysit.js'
import { HEAD, read } from '../fakes/facts.js'

const APP = 'a/app'
const NASTY = 'x\u001b[2J\u202ey'
const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const DROP = { files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+DROP TABLE users;' }]) }
type World = Awaited<ReturnType<typeof aBabysit>>

const journalOf = <T>(b: World, f: (j: ReturnType<typeof openJournal>) => T): T => {
  const journal = openJournal(join(b.paths.state, 'journal.db'))
  try { return f(journal) } finally { journal.close() }
}
const history = (b: World) => journalOf(b, (j) => j.history(APP, 7))
const events = (b: World, type: string) => journalOf(b, (j) => j.timeline(APP, 7).filter((e) => e.type === type))

// A real question of the program, about a change that cannot be undone.
const asked = async () => {
  const b = await aBabysit([APP])
  b.fake.addPr(APP, { ...DROP, title: `Drop ${NASTY}` })
  await b.run('add', b.clone(APP))
  const id = await vi.waitFor(() => {
    const found = history(b).questions[0]?.id
    if (found === undefined) throw new Error('nothing was asked yet')
    return found
  }, 10_000)
  return { b, id }
}
// Questions that are there before the PR is looked at. A paused repo leaves them as they are.
const stored = async (...questions: readonly Question[]) => {
  const b = await aBabysit([APP])
  await b.run('add', b.clone(APP))
  await b.run('pause')
  journalOf(b, (j) => {
    j.update(APP, 7, { questions })
    for (const { id } of questions)
      j.append({ at: 1, repo: APP, pr: 7, type: 'question.asked', actionId: null, reason: 'x', data: { id, title: 'A PR', url: 'https://example.com/7' } })
  })
  return b
}
// The same short ID in another PR.
const alsoIn = (b: World, repo: string, pr: number, question: Question) => journalOf(b, (j) => {
  j.update(repo, pr, { questions: [question] })
  j.append({ at: 2, repo, pr, type: 'question.asked', actionId: null, reason: 'x', data: { id: question.id, title: 'Another PR', url: 'https://example.com/8' } })
})
const PRODUCT = aQuestion({ id: 'q1234567', situation: 'product_decision', canBeAlways: true, text: 'Which one?\nProposal: both.\nApprove: yes.', proposal: 'both' })

describe('questions', () => {
  test('shows the repo, the PR, its link, what is asked and the proposal, and how to answer', async () => {
    const { b, id } = await asked()
    const { code, out } = await b.run('questions')
    expect(code).toBe(0)
    expect(out).toContain(`${id}  a/app#7  Drop x\\u{1b}[2J\\u{202e}y`)
    expect(out).toContain(b.fake.factsOf(APP, 7).url)
    expect(out).toContain('DROP TABLE users')
    expect(out).toContain('Proposal: merge it.')
    expect(out).toContain(`babysit answer ${id}`)
    expect(out).not.toContain('\u001b')
  })
  test('shows the files and the worktree of a prepared change', async () => {
    const b = await stored(PRODUCT)
    const work = aWork({ state: 'reviewed', needsAnswer: true, problem: PRODUCT.problem, output: { files: ['src/a.ts', `src/${NASTY}.ts`] } })
    journalOf(b, (j) => j.update(APP, 7, { work, workspace: aWorkspace({ path: '/tmp/tree-7' }) }))
    const { out } = await b.run('questions')
    expect(out).toContain('/tmp/tree-7')
    expect(out).toContain('src/a.ts')
    expect(out).toContain('src/x\\u{1b}[2J\\u{202e}y.ts')
    const { questions } = JSON.parse((await b.run('questions', '--json')).out)
    expect(questions).toMatchObject([{
      id: 'q1234567', repo: APP, pr: 7, title: 'A PR', link: 'https://example.com/7', proposal: 'both', canBeAlways: true,
      prepared: { path: '/tmp/tree-7', files: ['src/a.ts', `src/${NASTY}.ts`] },
    }])
  })
  test('says when there is none, and leaves out what is answered or no longer asked', async () => {
    const b = await stored(PRODUCT)
    await b.run('answer', PRODUCT.id, '--approve')
    expect((await b.run('questions')).out).toBe('No question is open.\n')
    expect(JSON.parse((await b.run('questions', '--json')).out)).toEqual({ questions: [], problems: [] })
  })
  test('does not show those of a repo that is only watched or no longer watched, and takes no answer', async () => {
    const b = await stored(PRODUCT)
    await b.run('remove', b.clone(APP))
    expect((await b.run('questions')).out).toBe('No question is open.\n')
    expect(await b.run('answer', PRODUCT.id, '--approve')).toMatchObject({ code: 1, err: 'a/app is not watched, so nothing would follow from an answer. Watch it first: babysit add <path of its clone>\n' })
    await b.run('add', b.clone(APP), '--watch-only')
    expect((await b.run('questions')).out).toBe('No question is open.\n')
    expect(await b.run('answer', PRODUCT.id, '--approve')).toMatchObject({ code: 1, err: `a/app is only watched, so nothing would follow from an answer. To let the program act there, run: babysit remove ${b.clone(APP)}, and then: babysit add ${b.clone(APP)}\n` })
  })
  test('says which PR it cannot read', async () => {
    const b = await stored(PRODUCT)
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(b.paths.state, 'journal.db'))
    db.exec("UPDATE pr_history SET history = '{}'")
    db.close()
    const { code, out } = await b.run('questions')
    expect(code).toBe(0)
    expect(out).toContain('Problem: The stored history of a/app#7 is damaged')
  })
})

describe('answer', () => {
  test('--approve alone is enough, and the PR is looked at right away', async () => {
    const { b, id } = await asked()
    const { code, out } = await b.run('answer', id, '--approve')
    expect({ code, out }).toEqual({ code: 0, out: `The answer to ${id} is stored: approve. a/app#7 goes on.\n` })
    await vi.waitFor(() => expect(b.fake.effects()).toEqual(['merge a/app#7']), 5000)
    expect(events(b, 'question.answered')).toMatchObject([{ data: { id, choice: 'approve', text: null, scope: 'once', dropped: null } }])
  })
  test('twice counts once, and another one afterwards is refused', async () => {
    const b = await stored(PRODUCT)
    const args = ['answer', PRODUCT.id, '--instead', 'only the new one'] as const
    expect(JSON.parse((await b.run(...args, '--json')).out)).toMatchObject({ id: PRODUCT.id, repo: APP, pr: 7, isNew: true, rule: null })
    const attempts = history(b).attempts
    expect(await b.run(...args)).toMatchObject({ code: 0, out: expect.stringContaining('was answered like this before') })
    expect(events(b, 'question.answered')).toHaveLength(1)
    expect(history(b).attempts).toEqual(attempts)
    expect(await b.run('answer', PRODUCT.id, '--approve')).toMatchObject({ code: 1, err: `question ${PRODUCT.id} is answered already: instead, "only the new one". An answer cannot be changed. See what followed from it with: babysit why a/app#7\n` })
  })
  test('to a closed question says why it closed', async () => {
    const { b, id } = await asked()
    b.fake.change(APP, 7, { state: 'closed' })
    // Pausing and going on makes the program look.
    await b.run('pause')
    await b.run('resume')
    await vi.waitFor(() => expect(events(b, 'question.closed')).toHaveLength(1), 5000)
    expect(await b.run('answer', id, '--approve')).toEqual({ code: 1, out: '', err: `question ${id} is closed: the PR is closed. See the open ones with: babysit questions\n` })
    expect(await inTerminal(b.home, [], 'answer', id)).toEqual({ code: 1, out: '', err: `question ${id} is closed: the PR is closed. See the open ones with: babysit questions\n` })
  })
  test('to a question that was answered and is over says so', async () => {
    const answer = { choice: 'reject', text: null, scope: 'once', mode: null } as const
    const b = await stored({ ...PRODUCT, state: 'closed', answer })
    expect(await b.run('answer', PRODUCT.id, '--approve')).toMatchObject({ code: 1, err: expect.stringContaining('it was answered with reject, and the PR has changed since') })
  })
  test('to no question', async () => {
    const b = await stored()
    expect(await b.run('answer', 'q0\u001b', '--approve')).toMatchObject({ code: 1, err: 'there is no question q0\\u{1b}. See the open ones with: babysit questions\n' })
    expect(await inTerminal(b.home, [], 'answer', 'q0')).toMatchObject({ code: 1, err: 'there is no question q0. See the open ones with: babysit questions\n' })
  })
  test('goes to the repo in which the program acts, if a question of another one has the same ID', async () => {
    const b = await stored(PRODUCT)
    alsoIn(b, 'a/former', 3, PRODUCT)
    expect(await b.run('answer', PRODUCT.id, '--approve')).toMatchObject({ code: 0, out: expect.stringContaining('a/app#7 goes on') })
    // Answered here, but open there, where nothing would follow.
    expect(await b.run('answer', PRODUCT.id, '--reject')).toMatchObject({ code: 1, err: expect.stringContaining('is answered already') })
  })
  test('is refused with both PRs if two open questions have that ID', async () => {
    const b = await stored(PRODUCT)
    alsoIn(b, APP, 8, PRODUCT)
    const err = `question ${PRODUCT.id} is open for a/app#7 and a/app#8, so nobody knows which one you mean, and nothing was changed. Settle one of the PRs on GitHub yourself. When it is closed, its question closes too, and you can answer the other one.\n`
    expect(await b.run('answer', PRODUCT.id, '--approve')).toEqual({ code: 1, out: '', err })
    expect(await inTerminal(b.home, [], 'answer', PRODUCT.id)).toEqual({ code: 1, out: '', err })
    expect(events(b, 'question.answered')).toEqual([])
  })
  test('that drops a held change is stored together with that', async () => {
    const b = await stored(PRODUCT)
    const work = aWork({ state: 'reviewed', needsAnswer: true, problem: PRODUCT.problem })
    journalOf(b, (j) => j.update(APP, 7, { work, hardCalls: [aHardCall({ state: 'asked', problem: PRODUCT.problem, rounds: [aRound()] })] }))
    const { out } = await b.run('answer', PRODUCT.id, '--reject')
    expect(out).toContain('The prepared change is thrown away.')
    expect(history(b)).toMatchObject({ work: { state: 'dropped' }, questions: [{ state: 'answered', answer: { choice: 'reject' } }] })
    expect(events(b, 'question.answered')).toMatchObject([{ data: { dropped: work.id } }])
  })
  test('with a secret in its text is not stored anywhere', async () => {
    const b = await stored(PRODUCT)
    const { code, err } = await b.run('answer', PRODUCT.id, '--instead', `use ${SECRET}`, '--always', 'decide')
    expect(code).toBe(1)
    expect(err).toContain('GitHub token')
    expect(err).not.toContain(SECRET)
    expect(history(b).questions).toMatchObject([{ state: 'open' }])
    expect(journalOf(b, (j) => JSON.stringify(j.since(0)))).not.toContain(SECRET)
    expect(readFileSync(join(b.paths.config, 'rules.toml'), { encoding: 'utf8', flag: 'a+' })).toBe('')
  })
})

describe('answer --always', () => {
  const rules = (b: World) => readFileSync(join(b.paths.config, 'rules.toml'), { encoding: 'utf8', flag: 'a+' })
  test('also stores a rule, once', async () => {
    const b = await stored(PRODUCT)
    const args = ['answer', PRODUCT.id, '--instead', 'keep both', '--always', 'decide'] as const
    expect((await b.run(...args)).out).toContain('The rule rule-q1234567 is stored: product decision in a/app, decide.')
    expect(rules(b)).toContain('guidance = "keep both"')
    const before = rules(b)
    expect(await b.run(...args)).toMatchObject({ code: 0, out: 'q1234567 was answered like this before, so nothing was changed.\nThe rule rule-q1234567 is in force: product decision in a/app, decide.\n' })
    expect(rules(b)).toBe(before)
    expect(before.match(/\[\[rule\]\]/g)).toHaveLength(1)
  })
  test('given again does not bring back a rule that the owner deleted, and says so', async () => {
    const b = await stored(PRODUCT)
    const args = ['answer', PRODUCT.id, '--approve', '--always', 'decide'] as const
    await b.run(...args)
    writeFileSync(join(b.paths.config, 'rules.toml'), '')
    await vi.waitFor(async () => expect((await b.run(...args)).out).toBe(
      'q1234567 was answered like this before, so nothing was changed.\nIts rule rule-q1234567 is no longer in force, and was not stored again.\n'), 10_000)
    expect(rules(b)).toBe('')
  }, 15_000)
  describe('after the program ended between the rule and the answer', () => {
    // The rule is there, and the question is still open.
    const interrupted = async () => {
      const b = await stored(PRODUCT)
      await b.run('answer', PRODUCT.id, '--instead', 'keep both', '--always', 'decide')
      journalOf(b, (j) => j.update(APP, 7, { questions: [PRODUCT] }))
      return b
    }
    test('the same answer goes on with that rule', async () => {
      const b = await interrupted()
      const before = rules(b)
      const { code, out } = await b.run('answer', PRODUCT.id, '--instead', 'keep both', '--always', 'decide')
      expect({ code, out }).toEqual({ code: 0, out: 'The answer to q1234567 is stored: instead. a/app#7 goes on.\nThe rule rule-q1234567 is stored: product decision in a/app, decide.\n' })
      expect(rules(b)).toBe(before)
      expect(history(b).questions).toMatchObject([{ state: 'answered', answer: { text: 'keep both', mode: 'decide' } }])
    })
    test('another answer is stored, and the owner hears of the rule and how to remove it', async () => {
      const b = await interrupted()
      const { code, out } = await b.run('answer', PRODUCT.id, '--approve')
      expect({ code, out }).toEqual({ code: 0, out: `The answer to q1234567 is stored: approve. a/app#7 goes on.\nThe rule rule-q1234567 of an earlier try is still in force: product decision in a/app, decide. To remove it, delete its [[rule]] from ~/.config/babysit/rules.toml.\n` })
      expect(history(b).questions).toMatchObject([{ state: 'answered', answer: { choice: 'approve', scope: 'once' } }])
    })
    test('another rule is refused until the first one is gone', async () => {
      const b = await interrupted()
      const { code, err } = await b.run('answer', PRODUCT.id, '--approve', '--always', 'ask-me')
      expect(code).toBe(1)
      expect(err).toBe('The rule rule-q1234567 of an earlier try is still in force, and says something else: product decision in a/app, decide. No answer was stored. To remove it, delete its [[rule]] from ~/.config/babysit/rules.toml. Then answer again.\n')
      expect(history(b).questions).toMatchObject([{ state: 'open' }])
    })
  })
  test('is refused where no rule can help, and the question stays open', async () => {
    const { b, id } = await asked()
    expect(await b.run('answer', id, '--approve', '--always', 'decide')).toMatchObject({ code: 1, err: expect.stringContaining('irreversible_change = false') })
    expect(rules(b)).toBe('')
    expect(history(b).questions).toMatchObject([{ state: 'open' }])
  })
  test('stores no answer if the rule cannot be stored', async () => {
    const b = await stored(PRODUCT)
    writeFileSync(join(b.paths.config, 'rules.toml'), 'nonsense')
    expect(await b.run('answer', PRODUCT.id, '--approve', '--always', 'decide')).toMatchObject({ code: 1, err: expect.stringContaining('rules.toml was not changed') })
    expect(history(b).questions).toMatchObject([{ state: 'open' }])
  })
  test('does not take a rule with its ID for its own if it says something else', async () => {
    const b = await stored(PRODUCT)
    const file = join(b.paths.config, 'rules.toml')
    writeFileSync(file, `[[rule]]\nid = "rule-q1234567"\nrepo = "a/app"\nsituation = "product_decision"\nmode = "ask-me"\ndate = "2026-01-01"\nquestion = "q1234567"\n`)
    await vi.waitFor(async () => expect((await b.run('answer', PRODUCT.id, '--approve', '--always', 'decide')).err).toContain('The rule rule-q1234567 of an earlier try is still in force'), 10_000)
    expect(history(b).questions).toMatchObject([{ state: 'open' }])
  })
})

describe('what is missing', () => {
  const ID = PRODUCT.id
  test.each<[string, readonly string[], string]>([
    ['no choice', [ID], '--approve, --reject or --instead'],
    ['two choices', [ID, '--approve', '--reject'], 'only one of'],
    ['no words', [ID, '--instead'], '--instead needs a text'],
    ['empty words', [ID, '--instead', ' '], '--instead needs a text'],
    ['no mode', [ID, '--approve', '--always'], '--always needs a mode: decide, second-opinion or ask-me'],
    ['another mode', [ID, '--approve', '--always', 'never'], 'decide, second-opinion, ask-me'],
  ])('is an error without a terminal: %s', async (_, args, words) => {
    const b = await stored(PRODUCT)
    const { code, out, err } = await b.run('answer', ...args)
    expect({ code, out }).toEqual({ code: 1, out: '' })
    expect(err).toContain(words)
    expect(history(b).questions).toMatchObject([{ state: 'open' }])
  })
  test('is asked for in a terminal, after the question itself', async () => {
    const b = await stored(PRODUCT)
    const { code, out } = await inTerminal(b.home, ['what?', 'i', '', 'keep both', 'maybe', 'second-opinion'], 'answer', ID, '--always')
    expect(code).toBe(0)
    expect(out.indexOf('Which one?')).toBeLessThan(out.indexOf('what?'))
    expect(history(b).questions).toMatchObject([{ answer: { choice: 'instead', text: 'keep both', scope: 'always', mode: 'second-opinion' } }])
  })
  test('is not asked for if nothing is missing, or if the question is not open', async () => {
    const b = await stored(PRODUCT)
    expect(await inTerminal(b.home, [], 'answer', ID, '--reject')).toMatchObject({ code: 0 })
    expect(await inTerminal(b.home, [], 'answer', ID)).toMatchObject({ code: 1, out: '', err: expect.stringContaining('is answered already: reject. An answer cannot be changed') })
  })
  test('is not asked for for ever', async () => {
    const b = await stored(PRODUCT)
    expect(await inTerminal(b.home, ['x', 'y', 'z', 'a'], 'answer', ID)).toMatchObject({ code: 1, err: expect.stringContaining('nothing was changed') })
    expect(history(b).questions).toMatchObject([{ state: 'open', headSha: HEAD }])
  })
})

test.each([['questions'], ['answer', 'q1', '--approve']])('%s says how to start the background program', async (...args) => {
  expect(await command(aHome(), ...args)).toEqual({ code: 1, out: '', err: 'babysit is not running. Start it with: babysit install\n' })
})
