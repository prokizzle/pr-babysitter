// A program that is killed after so many steps. A step is anything that it journals or that the forge carries out. From
// then on nothing that it does has any effect.
import type { Journal } from '../../src/journal/journal.js'

const WRITES: readonly (string | symbol)[] = ['append', 'intend', 'complete', 'update', 'transaction']

export const mortal = (journal: Journal, livesFor: number) => {
  let steps = 0
  let isDead = false
  const alive = () => { if (isDead) throw new Error('killed') }
  const step = () => {
    steps += 1
    if (steps === livesFor) isDead = true
    alive()
  }
  let depth = 0
  const watched = new Proxy(journal, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      return (...args: readonly unknown[]) => {
        alive()
        depth += 1
        let result: unknown
        try { result = Reflect.apply(value, target, args) } finally { depth -= 1 }
        // What is inside a transaction is one step with it.
        if (depth === 0 && WRITES.includes(name)) step()
        return result
      }
    },
  }) as Journal
  return { journal: watched, alive, step, steps: () => steps, isDead: () => isDead, kill: () => { isDead = true } }
}
