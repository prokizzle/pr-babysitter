// A change is told once, and then again for each of its steps with a program that is killed right after that step. A new
// one goes on, and others must see exactly what they would have seen without it.
import { expect, vi } from 'vitest'
import type { Forge } from '../../src/core/ports.js'
import { mortal } from './mortal.js'
import type { Story } from './story.js'

// No agent here is a real one, so there is nothing to look for.
vi.mock('../../src/sandbox/end-job.js', async (original) => ({ ...(await original<object>()), endJob: () => Promise.resolve(0) }))

const PATHS = ['src/a.ts', 'src/one.ts', 'pnpm-lock.yaml']

const live = async (tell: () => Promise<Story>, livesFor: number) => {
  const s = await tell()
  const first = mortal(s.journal, livesFor)
  // The forge does it, and the program never hears of it.
  const dying = <P, R>(call: (p: P) => Promise<R>) => async (p: P): Promise<R> => {
    first.alive()
    const result = await call(p)
    first.step()
    return result
  }
  const forge: Forge = { ...s.forge, act: dying(s.forge.act), workspace: dying(s.forge.workspace) }
  await s.start({ journal: first.journal, forge })
  await s.passes(3)
  if (first.isDead()) {
    await s.stop()
    await s.start()
  }
  await s.passes(first.isDead() ? 6 : 1)
  return { s, steps: first.steps() }
}

export const LONG = 600_000

export const killedAfterEachStep = async (tell: () => Promise<Story>, expected: readonly string[]): Promise<void> => {
  const { s, steps } = await live(tell, Infinity)
  expect(s.happened()).toEqual(expected)
  const files = PATHS.map((path) => s.git.file(7, path))
  expect(steps).toBeGreaterThan(20)
  for (let killedAfter = 1; killedAfter <= steps; killedAfter += 1) {
    const { s: again } = await live(tell, killedAfter)
    const when = `killed after step ${killedAfter} of ${steps}`
    expect(again.happened(), when).toEqual(expected)
    expect(PATHS.map((path) => again.git.file(7, path)), when).toEqual(files)
    expect(again.history().runningJob, when).toBeNull()
    expect(again.history().work, when).toBeNull()
    expect(again.w.worktrees(), when).toEqual([])
    expect(again.journal.unfinished(), when).toEqual([])
  }
}
