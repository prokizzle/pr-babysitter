import { join } from 'node:path'
import { expect, test } from 'vitest'
import { forgeClient } from '../../../src/daemon/plugin-clients.js'
import { forgeContract } from '../../contract/forge.contract.js'
import { REPO } from '../../fakes/github.js'
import { BRANCH, githubClone, type GithubClone } from '../../fakes/github-clone.js'
import { isUp, start } from '../../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../../..')
const COMMAND = [process.execPath, '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, 'src/plugins/github/main.ts')]

// The real plugin in its own process. Only `gh` is not real.
let current: GithubClone

const world = () => {
  const g = githubClone()
  current = g
  return {
    ref: { repo: REPO, path: g.clone, pr: 7 },
    folder: g.folder,
    headSha: () => g.tip(BRANCH),
    moveHead: () => g.commit(BRANCH, { 'moved.txt': 'moved\n' }),
  }
}
const plugin = () => start(COMMAND, current.gh.env)

forgeContract(plugin, world)

test('introduces itself', async () => {
  world()
  const handle = plugin()
  await isUp(handle)
  expect(handle.hello).toMatchObject({ kind: 'forge', name: 'github' })
})

test('a login that does not work is a problem of the setup, not a crash', async () => {
  world()
  current.gh.answer('--version', { text: 'gh version 2' })
  current.gh.answer('GET user', { status: 401, error: 'Bad credentials' })
  expect((await forgeClient(plugin()).check({})).ok).toBe(false)
})
