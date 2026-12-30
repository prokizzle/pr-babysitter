// The whole program without agents: an engine with the fake forge, a real journal and real owner files.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type { Forge } from '../../src/core/ports.js'
import { openConfigStore, type OpenConfigStore, type WatchedRepo } from '../../src/daemon/config-store.js'
import { createEngine, type Engine } from '../../src/daemon/engine.js'
import { openState } from '../../src/daemon/state.js'
import type { Journal } from '../../src/journal/journal.js'
import { testClock, type TestClock } from './clock.js'
import { aComment, NOW, read } from './facts.js'
import { fakeForge, type FakeForge } from './forge.js'

export const APP = 'a/app'

export interface World {
  readonly time: TestClock
  readonly fake: FakeForge
  readonly journal: Journal
  readonly config: OpenConfigStore
  readonly logged: () => readonly string[]
  readonly watched: (repo?: string, over?: Partial<WatchedRepo>) => WatchedRepo
  readonly journalFile: string
  writeConfig(text: string): void
  start(over?: { readonly forge?: Forge; readonly journal?: Journal }): Promise<Engine>
  worktrees(repo?: string): readonly string[]
  // The types in the timeline of a PR.
  types(pr?: number, repo?: string): readonly string[]
}

let closing: readonly (() => Promise<void>)[] = []

afterEach(async () => {
  const all = closing
  closing = []
  for (const close of all) await close()
})

// Without `looksForEdits`, the config store does not wake up every two seconds, which would take long.
export const aWorld = (settings = '', repos: readonly string[] = [APP], looksForEdits = false): World => {
  const folder = mkdtempSync(join(tmpdir(), 'babysit-engine-'))
  const time = testClock(NOW)
  const fake = fakeForge(time.clock)
  const files = join(folder, 'config')
  const work = join(folder, 'worktrees')
  const writeConfig = (text: string) => writeFileSync(join(files, 'config.toml'), `[worktrees]\ndir = "${work}"\n${text}`)
  const watched = (repo = APP, over: Partial<WatchedRepo> = {}): WatchedRepo =>
    ({ repo, path: join(folder, 'clones', repo), mode: 'act', paused: false, ...over })
  mkdirSync(files)
  writeConfig(settings)
  for (const repo of repos) {
    fake.addRepo(repo)
    mkdirSync(watched(repo).path, { recursive: true })
  }
  const journal = openState(join(folder, 'state'), time.clock)
  const config = openConfigStore({ folder: files, journal, clock: time.clock })
  config.saveRepos(repos.map((repo) => watched(repo)))
  if (!looksForEdits) config.close()
  let engines: readonly Engine[] = []
  let logged: readonly string[] = []
  closing = [...closing, async () => {
    await Promise.all(engines.map((e) => e.stop()))
    config.close()
    journal.close()
    rmSync(folder, { recursive: true })
  }]
  return {
    time, fake, journal, config, watched, writeConfig,
    journalFile: join(folder, 'state', 'journal.db'),
    logged: () => logged,
    start: async (over = {}) => {
      const log = (line: string) => { logged = [...logged, line] }
      const engine = createEngine({ forge: fake.forge, journal, config, clock: time.clock, log, ...over })
      engines = [...engines, engine]
      engine.start()
      await time.pass(0)
      return engine
    },
    worktrees: (repo = APP) => {
      const at = join(work, repo.split('/')[1] ?? '')
      return existsSync(at) ? readdirSync(at) : []
    },
    types: (pr = 7, repo = APP) => journal.timeline(repo, pr).map((e) => e.type),
  }
}

// A PR with a comment that nobody has read yet.
export const unread = { comments: read([aComment()]) }

// How often the engine asked for the facts of a PR in this repo.
export const factsOf = (w: World, repo = APP) => w.fake.calls('facts').filter((c) => c.repo === repo).length

// A second clone of the same repo.
export const movedTo = (w: World): string => {
  const path = join(w.watched().path, '..', 'moved', APP)
  mkdirSync(path, { recursive: true })
  return path
}
