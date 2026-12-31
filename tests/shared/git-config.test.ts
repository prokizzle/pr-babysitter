import { expect, test } from 'vitest'
import { withoutFileWatcher } from '../../src/shared/git-config.js'

test('git is told to start no file watcher', () =>
  expect(withoutFileWatcher({ PATH: '/bin' })).toEqual({ PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' }))
test('what git is told already stays, and the last word counts', () => {
  const env = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c', GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'true' }
  expect(withoutFileWatcher(env)).toEqual({ ...env, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: 'false' })
  expect(env.GIT_CONFIG_COUNT).toBe('2')
})
// With such a count, git would not run at all.
test.each(['', 'x', '-1', '1.5'])('a count that is none, %j, is taken for 0', (count) =>
  expect(withoutFileWatcher({ GIT_CONFIG_COUNT: count })).toMatchObject({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor' }))
