// What the commands touch outside the program: launchctl, PATH and the plugins. Nothing here is real.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Machine } from '../../src/cli/context.js'
import type { Launchctl } from '../../src/service/launchd.js'
import { fakeAgents } from './agent.js'
import { testClock } from './clock.js'
import { asPlugin, fakeForge } from './forge.js'
import { fakeNotifier } from './notifier.js'

const NOT_FOUND = 113

// It knows one service, and remembers what it was told to change.
export const fakeLaunchctl = () => {
  let isLoaded = false
  let changes: readonly string[] = []
  let looksUntilGone = 0
  let looksLeft: number | null = null
  let failures: ReadonlyMap<string, { readonly code: number; readonly error: string }> = new Map()
  const run: Launchctl = async (args) => {
    const [verb = ''] = args
    if (verb === 'print') {
      if (looksLeft !== null) {
        if (looksLeft === 0) [isLoaded, looksLeft] = [false, null]
        else looksLeft -= 1
      }
      return isLoaded ? { code: 0, error: '' } : { code: NOT_FOUND, error: 'Could not find service' }
    }
    changes = [...changes, args.join(' ')]
    const failure = failures.get(verb)
    if (failure !== undefined) return failure
    if (verb === 'bootout') looksLeft = looksUntilGone
    if (verb === 'bootstrap') {
      if (isLoaded) return { code: 5, error: 'Bootstrap failed: 5: Input/output error' }
      isLoaded = true
    }
    return { code: 0, error: '' }
  }
  return {
    run,
    changes: () => changes,
    isLoaded: () => isLoaded,
    // How often it can be looked at before it is gone.
    endsAfter: (looks: number) => { looksUntilGone = looks },
    fails: (verb: string, code: number, error: string) => { failures = new Map([...failures, [verb, { code, error }]]) },
  }
}

export const aMachine = (over: Partial<Machine> = {}): Machine => ({
  node: '/opt/node/bin/node', nodeVersion: '24.13.0', script: '/opt/babysit/dist/cli/main.js', path: '/usr/bin:/bin', uid: 501,
  versionOf: async () => '24.13.0', launchctl: fakeLaunchctl().run, wait: async () => {},
  starters: { startForge: () => asPlugin(fakeForge(testClock(0).clock).forge), startAgent: fakeAgents().start, startNotifier: fakeNotifier().start },
  ...over,
})

// A folder for PATH with programs that do nothing.
export const programsIn = (folder: string, ...names: readonly string[]): string => {
  mkdirSync(folder, { recursive: true })
  for (const name of names) writeFileSync(join(folder, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  return folder
}
