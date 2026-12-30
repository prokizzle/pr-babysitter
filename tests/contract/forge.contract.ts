// What every forge plugin must do. A plugin's test calls `forgeContract` with a way to start the plugin, and
// with one PR that the plugin can see: only the plugin's own test can make one, and push to it.
import { existsSync, readdirSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import type { Forge, PrRef } from '../../src/core/ports.js'
import { forgeClient } from '../../src/daemon/plugin-clients.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import { mustHave } from '../fakes/must-have.js'

export interface ForgeWorld {
  // An open PR on a branch of the repo itself, which its author may push to. `path` is a clone.
  readonly ref: PrRef
  // An empty or missing folder for worktrees.
  readonly folder: string
  headSha(): string
  // Pushes to the PR as somebody else, and gives the new head.
  moveHead(): string
}

export const forgeContract = (start: () => PluginHandle, world: () => ForgeWorld): void => {
  describe('the contract of a forge', () => {
    const ready = (): { readonly forge: Forge; readonly w: ForgeWorld } => {
      const w = world()
      return { w, forge: forgeClient(start()) }
    }
    const clone = ({ ref: { repo, path } }: ForgeWorld) => ({ repo, path })
    const workspace = (forge: Forge, w: ForgeWorld, op: 'start' | 'leave' | 'discard', expectSha: string) =>
      forge.workspace({ ...w.ref, folder: w.folder, op, expectSha })
    const worktrees = (w: ForgeWorld) => (existsSync(w.folder) ? readdirSync(w.folder) : [])

    test('says that it is a forge', async () => {
      const { forge, w } = ready()
      expect((await forge.profile(clone(w))).viewer).not.toBe('')
    })
    test('lists the PR as its facts describe it', async () => {
      const { forge, w } = ready()
      const [{ prs }, facts] = await Promise.all([forge.overview(clone(w)), forge.facts(w.ref)])
      expect(prs.find((p) => p.number === w.ref.pr)?.headSha).toBe(w.headSha())
      expect(facts).toMatchObject({ number: w.ref.pr, headSha: w.headSha(), state: 'open' })
    })
    test('names no PR as merged that was not asked about', async () => {
      const { forge, w } = ready()
      expect(await forge.merged({ ...clone(w), prs: [] })).toEqual([])
    })
    test('tells a missing file from a failed read', async () => {
      const { forge, w } = ready()
      expect(await forge.readFile({ ...clone(w), file: 'no-such-file.toml' })).toEqual({ text: null })
    })
    test('does not merge a head that nobody looked at', async () => {
      const { forge, w } = ready()
      const { headSha } = await forge.facts(w.ref)
      w.moveHead()
      const action = { type: 'merge', how: 'now', method: 'squash', sha: headSha } as const
      expect(await forge.act({ ...w.ref, actionId: 'contract-1', action })).toMatchObject({ done: false, armedAt: null })
      expect(await forge.facts(w.ref)).toMatchObject({ state: 'open' })
    })
    test('gives a worktree at the head, gives the same one again, and takes it away', async () => {
      const { forge, w } = ready()
      const first = await workspace(forge, w, 'start', w.headSha())
      expect(first).toMatchObject({ status: 'ok', headSha: w.headSha() })
      expect(existsSync(mustHave(first.path, 'the worktree'))).toBe(true)
      expect((await workspace(forge, w, 'start', w.headSha())).path).toBe(first.path)
      expect((await workspace(forge, w, 'leave', w.headSha())).status).toBe('ok')
      expect(worktrees(w)).toEqual([])
      expect((await workspace(forge, w, 'leave', w.headSha())).status).toBe('ok')
    })
    test('gives no worktree if the head moved after the facts', async () => {
      const { forge, w } = ready()
      const { headSha } = await forge.facts(w.ref)
      w.moveHead()
      expect((await workspace(forge, w, 'start', headSha)).status).toBe('stopped')
      expect(worktrees(w)).toEqual([])
    })
    test('discards a worktree whose head moved', async () => {
      const { forge, w } = ready()
      await workspace(forge, w, 'start', w.headSha())
      const moved = w.moveHead()
      expect((await workspace(forge, w, 'discard', moved)).status).toBe('ok')
      expect(worktrees(w)).toEqual([])
    })
  })
}
