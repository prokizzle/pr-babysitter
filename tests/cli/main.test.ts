import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = 0
})

test('babysit says it has no commands yet and fails', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  await import('../../src/cli/main.js')
  expect(write).toHaveBeenCalledWith('babysit: no commands yet\n')
  expect(process.exitCode).toBe(1)
})
