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

test('Bun, uv and Yarn have theirs in the list', () => {
  const { home, make, tmp } = world()
  const caches = ['.bun/install/cache', '.cache/uv', '.yarn/berry/cache'].map(make)
  expect(packageCachesIn(home, tmp)).toEqual(caches)
})

test('those of the owner are added, but none that has to do with a login or with what the owner closed', () => {
  const { home, make, tmp } = world()
  const own = make('.cache/own')
  const outside = make('disk/deno')
  for (const path of ['.config/babysit', '.aws/cache', 'secret/cache', 'above/secret']) make(path)
  const caches = ['~/.cache/own', outside, '~/.cache/gone', '~/.config', '~/.aws/cache', '~/secret/cache', '~/above']
  expect(packageCachesIn(home, tmp, { caches, closed: ['~/secret', '~/above/secret'] })).toEqual([own, outside])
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
