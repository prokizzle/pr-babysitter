// Folders that a check command may write to. Everything is in a temporary home.
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { packageCachesIn } from '../../src/daemon/package-caches.js'
import { aHome } from '../fakes/babysit.js'

const world = () => {
  const home = realpathSync(aHome())
  const make = (path: string) => { mkdirSync(join(home, path), { recursive: true }); return join(home, path) }
  return { home, make, tmp: make('tmp') }
}

test('only those that exist are given, by their real path', () => {
  const { home, make, tmp } = world()
  const store = make('Library/pnpm/store')
  const elsewhere = make('disk/cargo')
  make('.cargo')
  symlinkSync(elsewhere, join(home, '.cargo/registry'))
  expect(packageCachesIn(home, tmp)).toEqual([store, elsewhere])
})

test.each([
  ['a login', '.aws'], ['the marks of the jobs', 'tmp/jobs'], ['a folder that holds the logins', '.'], ['the state of the program', '.local/state/babysit'],
])('a link to %s is not followed', (_, target) => {
  const { home, make, tmp } = world()
  make(target)
  make('go/pkg')
  symlinkSync(join(home, target), join(home, 'go/pkg/mod'))
  expect(packageCachesIn(home, tmp)).toEqual([])
})
