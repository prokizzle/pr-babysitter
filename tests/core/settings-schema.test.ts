import { parse } from 'smol-toml'
import { expect, test, vi } from 'vitest'
import { parseRules } from '../../src/core/settings.js'

vi.mock('smol-toml', async (original) => ({
  ...(await original<typeof import('smol-toml')>()),
  parse: vi.fn(),
}))

test('a fault in the reader that is not about the text is thrown, not reported as bad TOML', () => {
  vi.mocked(parse).mockImplementation(() => {
    throw new RangeError('out of stack')
  })
  expect(() => parseRules('')).toThrow(RangeError)
})
