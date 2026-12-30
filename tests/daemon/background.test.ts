import { expect, test, vi } from 'vitest'
import { createBackground, type Task } from '../../src/daemon/background.js'

const task = (pr: number, repo = 'a/app'): Task => ({ repo, pr, kind: 'change', isAgent: true })
const world = () => {
  const [onEnd, onError] = [vi.fn(), vi.fn()]
  return { onEnd, onError, b: createBackground({ onEnd, onError }) }
}
const untilAborted = (signal: AbortSignal) => new Promise<void>((resolve) => { if (signal.aborted) return resolve(); signal.addEventListener('abort', () => resolve(), { once: true }) })

test('a task is known until it has ended, also with an error, and the end is told', async () => {
  const { b, onEnd, onError } = world()
  const end = Promise.withResolvers<void>()
  const one = task(1)
  b.start(one, () => end.promise)
  expect(b.taskOn('a/app', 1)).toBe(one)
  expect(b.taskOn('a/app', 2)).toBeNull()
  expect(() => b.start(task(1), async () => {})).toThrow('already')
  onEnd.mockImplementation(() => expect(b.tasks()).toEqual([]))
  end.reject(new Error('no'))
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith(one))
  expect(onError).toHaveBeenCalledWith(one, expect.any(Error))
})

test('one PR, a whole repo or everything can be cancelled, and after the stop nothing starts', async () => {
  const { b, onEnd } = world()
  for (const t of [task(1), task(2), task(3), task(1, 'b/lib')]) b.start(t, untilAborted)
  b.cancel('a/app', 1)
  await vi.waitFor(() => expect(b.tasks()).toHaveLength(3))
  b.cancel('a/app')
  await vi.waitFor(() => expect(b.tasks()).toHaveLength(1))
  await b.stop()
  expect(onEnd).toHaveBeenCalledTimes(4)
  b.start(task(9), untilAborted)
  expect(b.tasks()).toEqual([])
})
