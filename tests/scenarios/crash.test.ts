// The program is killed right after any step that it journals or that the forge carries out. A new one starts on
// the same journal and forge. Whatever the step was, everything happens exactly once.
import { expect, test } from 'vitest'
import { questionSubject } from '../../src/core/hard-calls.js'
import type { Answer } from '../../src/core/history.js'
import { withAnswer } from '../../src/core/questions.js'
import type { Journal } from '../../src/journal/journal.js'
import { aHardCall, aRound } from '../fakes/decide.js'
import { aBotReview, VIEWER } from '../fakes/forge.js'
import { aComment, aReading, MINUTE, NOW, read, writer } from '../fakes/facts.js'
import { aWorld, APP, type World } from '../fakes/engine.js'

// Behind its base, armed by the owner before somebody asked to wait, and blocked by the review of a bot.
const aFullRun = (): World => {
  const w = aWorld()
  w.fake.addPr(APP, {
    behindBase: true, armed: true, autoMerge: { at: NOW - 90 * MINUTE, by: writer(VIEWER) },
    comments: read([aComment()]), reviews: read([aBotReview]), reviewDecision: 'changes_requested',
  })
  w.journal.update(APP, 7, { readings: [aReading({ kind: 'hold' })] })
  return w
}
const settleTheHold = (w: World) => {
  const reply = aComment({ id: 'issue-2', at: NOW + MINUTE })
  w.fake.change(APP, 7, { comments: read([aComment(), reply]) })
  w.journal.update(APP, 7, { readings: [aReading({ kind: 'hold' }), aReading({ commentId: 'issue-2', settles: ['issue-1'] })] })
}

// Dies after so many steps. From then on nothing that it does has any effect.
const mortal = (w: World, livesFor: number) => {
  let steps = 0
  let isDead = false
  const step = () => {
    steps += 1
    if (steps !== livesFor) return
    isDead = true
    throw new Error('killed')
  }
  const alive = () => { if (isDead) throw new Error('killed') }
  const writes: readonly (string | symbol)[] = ['append', 'intend', 'complete', 'update', 'transaction']
  let depth = 0
  const journal = new Proxy(w.journal, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      return (...args: readonly unknown[]) => {
        alive()
        depth += 1
        let result: unknown
        try { result = Reflect.apply(value, target, args) } finally { depth -= 1 }
        // What is inside a transaction is one step with it.
        if (depth === 0 && writes.includes(name)) step()
        return result
      }
    },
  }) as Journal
  w.fake.beforeCall(alive)
  w.fake.afterEffect(step)
  return { journal, steps: () => steps, isDead: () => isDead }
}

interface Scenario {
  readonly world: () => World
  // What people do, each after the program had time to act on what was before.
  readonly events: readonly ((w: World) => void)[]
  readonly effects: readonly string[]
}

// What the command of the owner does.
const answerWith = (choice: Answer['choice']) => (w: World) => {
  const h = w.journal.history(APP, 7)
  const open = h.questions.find((q) => q.state === 'open')
  const result = withAnswer(h, open?.id ?? '', { choice, text: null, scope: 'once', mode: null })
  if ('refused' in result) throw new Error(result.refused)
  w.journal.update(APP, 7, result.patch)
  w.fake.change(APP, 7, {})
}
const asked = (w: World) => w.journal.since(0, ['question.asked']).map((e) => e.reason)

const run = async ({ world, events }: Scenario, livesFor: number) => {
  const w = world()
  const first = mortal(w, livesFor)
  const engine = await w.start({ journal: first.journal })
  let isReplaced = false
  const live = async () => {
    if (!first.isDead() || isReplaced) return
    isReplaced = true
    await engine.stop()
    w.fake.beforeCall(() => {})
    w.fake.afterEffect(() => {})
    await w.start()
  }
  await w.time.pass(2 * MINUTE)
  await live()
  await w.time.pass(2 * MINUTE)
  for (const happen of events) {
    happen(w)
    await w.time.pass(16 * MINUTE)
    await live()
    await w.time.pass(30 * MINUTE)
  }
  return { w, steps: first.steps() }
}

const armedByOwner: Scenario = {
  world: aFullRun,
  events: [settleTheHold],
  effects: ['disarm a/app#7', 'push a/app#7', 'dismiss a/app#7', 'merge a/app#7'],
}

// The program itself turned auto-merge on, or queued the PR, before somebody asked to wait.
const armedByProgram = (on: string, mergeQueue: boolean): Scenario => ({
  world: () => {
    const w = aWorld('[defaults]\nmerge_when = "anytime"\n')
    w.fake.profile(APP, { mergeQueue })
    w.fake.addPr(APP, {}, { missing: mergeQueue ? null : 'checks' })
    return w
  },
  events: [
    (w) => {
      w.fake.change(APP, 7, { comments: read([aComment()]) })
      w.journal.update(APP, 7, { readings: [aReading({ kind: 'hold' })] })
    },
    settleTheHold,
  ],
  effects: [`${on} a/app#7`, 'disarm a/app#7', `${on} a/app#7`],
})

// The owner has to allow the answer to a question, and a change that cannot be undone. An agent chose the answer before.
const asking: Scenario = {
  world: () => {
    const w = aWorld()
    w.fake.addPr(APP, {
      comments: read([aComment()]),
      files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+DROP TABLE users;' }]),
    })
    const call = { situation: 'question_from_person', subject: questionSubject('issue-1', 'v1'), problem: 'question' } as const
    w.journal.update(APP, 7, {
      readings: [aReading({ kind: 'question' })], hardCalls: [aHardCall({ ...call, rounds: [aRound({ choice: 'Both.' })] })],
    })
    return w
  },
  events: [answerWith('approve'), answerWith('approve')],
  effects: ['reply a/app#7', 'merge a/app#7'],
}

test.each<[string, Scenario, number]>([
  ['armed by its owner', armedByOwner, 15],
  ['armed by the program', armedByProgram('arm', false), 12],
  ['queued by the program', armedByProgram('queue', true), 12],
  ['asking its owner', asking, 10],
])('a kill after any step repeats nothing and leaves nothing out: %s', async (_, scenario, fewest) => {
  const { w, steps } = await run(scenario, Infinity)
  const pushes = scenario.effects.filter((e) => e.startsWith('push '))
  expect(w.fake.effects()).toEqual(scenario.effects)
  expect(steps).toBeGreaterThan(fewest)
  for (let killedAfter = 1; killedAfter <= steps; killedAfter += 1) {
    const { w: after } = await run(scenario, killedAfter)
    expect(after.fake.effects(), `killed after step ${killedAfter}`).toEqual(scenario.effects)
    expect(after.types().filter((t) => t === 'pr.updated'), `killed after step ${killedAfter}`).toHaveLength(pushes.length)
    expect(asked(after), `killed after step ${killedAfter}`).toEqual(asked(w))
    expect(after.worktrees(), `killed after step ${killedAfter}`).toEqual([])
    expect(after.journal.unfinished().filter((e) => e.type === 'disarm'), `killed after step ${killedAfter}`).toEqual([])
  }
}, 60_000)
