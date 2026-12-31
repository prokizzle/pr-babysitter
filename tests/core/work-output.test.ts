import { expect, test } from 'vitest'
import { filesOf } from '../../src/core/work-output.js'
import { aWork } from '../fakes/decide.js'

test('the files of work are known also if the rest of it cannot be read, and none are known of older work', () => {
  expect(filesOf(aWork({ output: { files: ['src/a.ts'] } }))).toEqual(['src/a.ts'])
  expect(filesOf(aWork({ output: { summary: 'x' } }))).toEqual([])
})
