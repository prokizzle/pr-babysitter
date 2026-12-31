// The background program in this process, with the fake forge and folders of its own, and the commands beside it.
// Every one is stopped after its test, also after a failed one.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach } from 'vitest'
import type { Machine } from '../../src/cli/context.js'
import { runCommand } from '../../src/cli/program.js'
import { runDaemon } from '../../src/daemon/main.js'
import { pathsFor, type Paths } from '../../src/shared/paths.js'
import { systemClock, type Clock } from '../../src/daemon/clock.js'
import { fakeAgents } from './agent.js'
import { NOW } from './facts.js'
import { fakeForge, asPlugin } from './forge.js'
import { aMachine } from './machine.js'
import { fakeNotifier } from './notifier.js'

// The day of the fake PRs begins at midnight there, so no summary is due.
const ZONE = 'America/Los_Angeles'

let closing: readonly (() => Promise<void>)[] = []
afterEach(async () => {
  const all = closing
  closing = []
  for (const close of all.toReversed()) await close()
})
export const afterwards = (close: () => Promise<void>): void => { closing = [...closing, close] }

// Short, because the path of a socket has to be.
export const aHome = (): string => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'b-')))
  afterwards(async () => rmSync(home, { recursive: true, force: true }))
  return home
}

// Without a template, the owner's own git hooks are not in it.
export const makeClone = (path: string): void => {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '--quiet', '--template=', path])
}

export interface Ran { readonly code: number; readonly out: string; readonly err: string }

// `typed` is what a person answers in a terminal, line by line. Without it, there is no terminal.
interface Around {
  readonly typed?: readonly string[]
  readonly machine?: Machine
  readonly now?: () => number
}
export const runWith = async (home: string, args: readonly string[], { typed, machine = aMachine(), now = Date.now }: Around): Promise<Ran> => {
  let [out, err] = ['', '']
  let left = typed ?? []
  const prompt = async (words: string): Promise<string> => {
    const [line, ...more] = left
    if (line === undefined) throw new Error('nothing was typed')
    left = more
    out += `${words}${line}\n`
    return line
  }
  const code = await runCommand(args, {
    home, cwd: home, now, machine,
    out: (text) => { out += text },
    err: (text) => { err += text },
    prompt: typed === undefined ? null : prompt,
  })
  return { code, out, err }
}
export const command = (home: string, ...args: readonly string[]): Promise<Ran> => runWith(home, args, {})
export const inTerminal = (home: string, typed: readonly string[], ...args: readonly string[]): Promise<Ran> => runWith(home, args, { typed })

export const aBabysit = async (repos: readonly string[] = [], settings = '') => {
  const home = aHome()
  const paths: Paths = pathsFor(home)
  // Real time, but from the day of the fake PRs on.
  const began = Date.now()
  const clock: Clock = { ...systemClock, now: () => NOW + Date.now() - began }
  const fake = fakeForge(clock)
  const notifier = fakeNotifier()
  const agents = fakeAgents()
  const clone = (repo: string) => join(home, 'clones', repo)
  for (const repo of repos) {
    fake.addRepo(repo)
    makeClone(clone(repo))
  }
  mkdirSync(paths.config, { recursive: true })
  if (settings !== '') writeFileSync(join(paths.config, 'config.toml'), settings)
  const start = async () => {
    const stopping = new AbortController()
    let logged: readonly string[] = []
    const started = Promise.withResolvers<void>()
    const ended = runDaemon({
      home, clock, signal: stopping.signal, startForge: () => asPlugin(fake.forge), startNotifier: notifier.start, zone: ZONE,
      // Never a real one.
      startAgent: (target) => agents.start(target),
      log: (line) => { logged = [...logged, line] },
      onStart: () => started.resolve(),
    })
    const stop = () => { stopping.abort(); return ended }
    await Promise.race([started.promise, ended])
    afterwards(stop)
    return { stop, logged: () => logged }
  }
  const daemon = await start()
  return { home, paths, clock, fake, agents, notifier, clone, daemon, start, run: (...args: readonly string[]) => command(home, ...args) }
}
