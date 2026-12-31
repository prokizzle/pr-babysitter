import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openState, pluginEnvironment, worktreesFolder } from '../../src/daemon/state.js'
import { testClock } from '../fakes/clock.js'
import { folder, NOW } from '../fakes/journal.js'

test.each([false, true])('the state folder is for its owner alone (there before: %s), and the journal has the given clock', (exists) => {
  const at = join(folder, 'state', 'babysit')
  if (exists) mkdirSync(at, { recursive: true })
  if (exists) chmodSync(at, 0o755)
  const journal = openState(at, testClock(NOW + 5).clock)
  expect(statSync(at).mode & 0o777).toBe(0o700)
  journal.intend({ id: 'x', repo: 'a/app', pr: 1, type: 'merge', reason: 'r', data: null })
  expect(journal.since(0)[0]?.at).toBe(NOW + 5)
  journal.close()
})

test('a plugin gets the names it needs and no secret', () => {
  const env = { PATH: '/bin', HOME: '/h', GH_TOKEN: 'x', ANTHROPIC_API_KEY: 'y', SSH_AUTH_SOCK: '/s' }
  expect(pluginEnvironment(env)).toEqual({ PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/s' })
})

test.each([[null, `${homedir()}/worktrees/app`], ['~/w', `${homedir()}/w/app`], ['/w', '/w/app']])('worktrees for %j go to %s', (dir, folder) =>
  expect(worktreesFolder(dir, 'a/app')).toBe(folder))
