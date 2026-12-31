// What every agent plugin must do. A plugin's test calls `agentContract` with a way to start the plugin, together with
// a stand-in for the agent's own program that does what it is told: only the plugin's own test knows how that one is
// started, and what it prints.
import { describe, expect, test, vi } from 'vitest'
import type { AgentRun } from '../../src/core/ports.js'
import { agentClient } from '../../src/daemon/plugin-clients.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import { isAlive, isUp } from '../fakes/plugin-host.js'

export type Does =
  | 'answer'
  // The same, with other text before and after it, such as a line of JSON that looks like an output.
  | 'answer among noise'
  | 'run out of budget'
  | 'have no login'
  | 'crash'
  // It starts a process of its own that does not end when asked to.
  | 'hang'

// What the agent's program was given when the plugin started it.
export interface Given {
  readonly prompt: string
  readonly schema: unknown
  readonly env: Readonly<Record<string, string>>
  readonly closed: readonly string[]
  readonly canWrite: boolean
  readonly isSandboxed: boolean
  // Its own process, and those that it started.
  readonly pids: readonly number[]
}

export interface AgentWorld {
  readonly handle: PluginHandle
  // An existing folder that stands for the worktree.
  readonly cwd: string
  // null: not started yet.
  readonly given: () => Given | null
}

export interface AgentTraits {
  // Whether the agent itself stops at a limit in dollars.
  readonly hasBudget: boolean
  // The names that its login needs in the environment.
  readonly loginNeeds: readonly string[]
}

// What the stand-in answers.
export const ANSWER = { verdict: 'fine', count: 2 }
export const SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string' }, count: { type: 'integer' } },
  required: ['verdict', 'count'],
  additionalProperties: false,
}
const LIMITS_MS = [1000, 4000, 16_000, 64_000]
// Enough for all of them. No test waits for it.
const TEST_MS = 120_000
const ALLOWED = ['PATH', 'HOME', 'USER', 'LANG', 'SHELL', 'TERM', 'TMPDIR', 'ZDOTDIR', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']
const PLANTED = { GH_TOKEN: 'decoy', SSH_AUTH_SOCK: '/decoy', DECOY_API_KEY: 'decoy', SHELL: '/bin/decoy' }

export const aRun = (cwd: string, over: Partial<AgentRun> = {}): AgentRun => ({
  cwd, prompt: 'Is it fine?\n"quotes" $(and) ✓', schema: SCHEMA, tier: 'cheap', model: null, writable: true, sandbox: true,
  extraWritable: [], denyWrite: [], denyRead: ['/decoy/login', '/decoy/mark/closed'], limitUsd: 1, limitMs: 20_000, ...over,
})

export const agentContract = (start: (does: Does, env: Readonly<Record<string, string>>) => AgentWorld, traits: AgentTraits): void => {
  describe('the contract of an agent', { timeout: TEST_MS }, () => {
    const run = async (does: Does, over: Partial<AgentRun> = {}, env = {}) => {
      const w = start(does, env)
      const result = await agentClient(w.handle).run(aRun(w.cwd, over))
      return { w, result, given: w.given() }
    }
    const allEnded = (w: AgentWorld) => expect((w.given()?.pids ?? []).filter(isAlive)).toEqual([])
    const hasStarted = (w: AgentWorld) => vi.waitFor(() => expect(w.given()?.pids.length).toBeGreaterThan(1), 10_000)

    test('says that it is an agent, and that its setup is fine', async () => {
      const { handle } = start('answer', {})
      await isUp(handle)
      expect(handle.hello?.kind).toBe('agent')
      expect(await agentClient(handle).check({})).toMatchObject({ ok: true, problems: [] })
    })
    test('says how to log in when there is no login', async () => {
      const report = await agentClient(start('have no login', {}).handle).check({})
      expect(report).toMatchObject({ ok: false, problems: [{ fix: expect.stringContaining('login') }] })
    })
    test.each(['answer', 'answer among noise'] as const)('gives the output and what it cost: %s', async (does) => {
      const { result } = await run(does)
      expect(result).toMatchObject({ ok: true, output: ANSWER })
      expect(result.usd ?? result.tokens).not.toBeNull()
    })
    test('hands on the prompt, the schema and every path that may not be read', async () => {
      const { given } = await run('answer')
      expect(given).toMatchObject({ prompt: aRun('').prompt, schema: SCHEMA })
      expect(given?.closed).toEqual(expect.arrayContaining([...aRun('').denyRead]))
    })
    test.each([['have no login', 'login'], ['crash', 'crash'], ...(traits.hasBudget ? [['run out of budget', 'budget'] as const] : [])] as const)(
      'when its program does this: %s, the reason is %s', async (does, why) => {
        const { w, result } = await run(does)
        expect(result).toMatchObject({ ok: false, why, detail: expect.stringMatching(/\w/) })
        expect(w.handle.state).toBe('up')
      })
    test('at the time limit, everything that it started has ended before the result is there', async () => {
      const w = start('hang', {})
      // On a busy machine, the stand-in may not even have started within a short limit. Then a longer one has to show it.
      for (const limitMs of LIMITS_MS) {
        expect(await agentClient(w.handle).run(aRun(w.cwd, { limitMs }))).toMatchObject({ ok: false, why: 'time' })
        if (w.given() !== null) break
      }
      expect(w.given()?.pids.length).toBeGreaterThan(1)
      allEnded(w)
    })
    test('a cancel ends everything that it started, and the plugin lives on', async () => {
      const w = start('hang', {})
      const cancel = new AbortController()
      const rejected = expect(agentClient(w.handle).run(aRun(w.cwd), cancel.signal)).rejects.toThrow('cancelled')
      await hasStarted(w)
      cancel.abort()
      await rejected
      await vi.waitFor(() => allEnded(w), 10_000)
      expect(w.handle.state).toBe('up')
    })
    test('the end of the plugin ends everything that it started', async () => {
      const w = start('hang', {})
      const rejected = expect(agentClient(w.handle).run(aRun(w.cwd))).rejects.toThrow('stopped')
      await hasStarted(w)
      await w.handle.stop()
      await rejected
      allEnded(w)
    })
    test('its program gets no variable that it does not need', async () => {
      const { given } = await run('answer', {}, PLANTED)
      // macOS adds the last one by itself.
      const others = Object.keys(given?.env ?? {}).filter((name) => ![...ALLOWED, ...traits.loginNeeds, '__CF_USER_TEXT_ENCODING'].includes(name))
      expect(others).toEqual([])
      expect(Object.values(given?.env ?? {}).filter((value) => value.includes('decoy'))).toEqual([])
      expect(given?.env).toMatchObject({ PATH: expect.any(String), HOME: expect.any(String), TMPDIR: expect.any(String), ZDOTDIR: expect.any(String) })
      expect(given?.env).toMatchObject({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' })
    })
    test.each([
      { writable: true, sandbox: true, isSandboxed: true },
      { writable: true, sandbox: false, isSandboxed: false },
      { writable: false, sandbox: true, isSandboxed: true },
      // What only reads needs no way out.
      { writable: false, sandbox: false, isSandboxed: true },
    ])('with %j', async ({ writable, sandbox, isSandboxed }) => {
      const { given } = await run('answer', { writable, sandbox })
      expect(given).toMatchObject({ canWrite: writable, isSandboxed })
    })
  })
}
