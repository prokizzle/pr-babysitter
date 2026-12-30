// A check command that installs packages, with a cache that the package manager made before. All of it is in a throwaway home.
import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { runCheck } from '../../src/daemon/check-command.js'
import { packageCachesIn } from '../../src/daemon/package-caches.js'
import { aTemporaryHome } from '../fakes/worktree.js'

const hasBun = spawnSync('bun', ['--version']).status === 0

test.skipIf(!hasBun)('bun can install if its cache is there', async () => {
  const { root, home: linked } = aTemporaryHome()
  const home = realpathSync(linked)
  mkdirSync(join(home, '.bun/install/cache'), { recursive: true })
  const cwd = join(root, 'tree')
  mkdirSync(join(cwd, 'dep'), { recursive: true })
  // From a folder, so that the test needs no network.
  writeFileSync(join(cwd, 'dep/package.json'), '{"name":"dep","version":"1.0.0"}')
  writeFileSync(join(cwd, 'package.json'), '{"name":"app","dependencies":{"dep":"file:./dep"}}')
  const install = (extraWritable: readonly string[]) => runCheck({ command: 'bun install', cwd, sandbox: true, extraWritable, limitMs: 60_000 })
  expect(await install([])).toMatchObject({ passed: false })
  expect(await install(packageCachesIn(home, join(root, 'other')))).toMatchObject({ passed: true })
}, 60_000)
