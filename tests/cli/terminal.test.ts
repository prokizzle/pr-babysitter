import { PassThrough } from 'node:stream'
import { expect, test } from 'vitest'
import { promptOn } from '../../src/cli/terminal.js'

test('the words are shown, and the line that is typed comes back', async () => {
  const [input, output] = [new PassThrough(), new PassThrough()]
  const prompt = promptOn(input, output)
  const first = prompt('Which one? ')
  input.write('both\n')
  expect(await first).toBe('both')
  const second = prompt('And now? ')
  input.write('none\n')
  expect(await second).toBe('none')
  expect(String(output.read())).toContain('Which one? ')
})
test('an end without an answer is an error', async () => {
  const input = new PassThrough()
  const asked = promptOn(input, new PassThrough())('Which one? ')
  input.end()
  await expect(asked).rejects.toThrow('Nothing was answered')
})
