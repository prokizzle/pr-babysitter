// The program is killed right after any step that it journals or that the forge carries out. A new one starts on
// the same journal and forge. Whatever the step was, everything happens exactly once.
import { expect, test } from 'vitest'
import type { Journal } from '../../src/journal/journal.js'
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
const EFFECTS = ['disarm a/app#7', 'push a/app#7', 'dismiss a/app#7', 'merge a/app#7']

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

const run = async (livesFor: number) => {
  const w = aFullRun()
  const first = mortal(w, livesFor)
  const engine = await w.start({ journal: first.journal })
  await w.time.pass(2 * MINUTE)
  const live = async () => {
    if (!first.isDead()) return
    await engine.stop()
    w.fake.beforeCall(() => {})
    w.fake.afterEffect(() => {})
    await w.start()
  }
  await live()
  await w.time.pass(2 * MINUTE)
  settleTheHold(w)
  await w.time.pass(16 * MINUTE)
  await live()
  await w.time.pass(30 * MINUTE)
  return { w, steps: first.steps() }
}

test('a kill after any step repeats nothing and leaves nothing out', async () => {
  const { w, steps } = await run(Infinity)
  expect(w.fake.effects()).toEqual(EFFECTS)
  expect(steps).toBeGreaterThan(15)
  for (let killedAfter = 1; killedAfter <= steps; killedAfter += 1) {
    const { w: after } = await run(killedAfter)
    expect(after.fake.effects(), `killed after step ${killedAfter}`).toEqual(EFFECTS)
    expect(after.worktrees(), `killed after step ${killedAfter}`).toEqual([])
  }
}, 60_000)
