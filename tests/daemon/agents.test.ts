import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { globalSettings, parseOwnerConfig } from '../../src/core/settings.js'
import { agentErrors, agentsInUse, startAgent, type AgentTarget } from '../../src/daemon/agents.js'
import { BUILT_IN_AGENTS } from '../../src/daemon/built-in.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import { isUp } from '../fakes/plugin-host.js'

const settings = (text: string) => {
  const parsed = parseOwnerConfig(text, [])
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return globalSettings(parsed.value)
}
const uses = (text: string) => agentsInUse(settings(text)).map(({ name, use }) => [name, use])
const MINE = '[[plugin]]\nname = "mine"\ncommand = ["/x/mine", "a"]\n'

// Codex cannot keep a command away from the environment of the owner's other programs. Only the owner can accept that.
test('Claude does everything, and Codex nothing until the owner has chosen', () => {
  expect(BUILT_IN_AGENTS).toEqual({ claude: 'everything', codex: 'off' })
  expect(uses('')).toEqual([['claude', 'everything']])
  expect(uses('[[agent]]\nname = "codex"\nmodels = { cheap = "gpt-x" }')).toEqual([['claude', 'everything']])
})
test('what the owner chose counts, and an agent that is not named keeps its default', () => {
  expect(uses('[[agent]]\nname = "codex"\nuse = "second-opinion"')).toEqual([['claude', 'everything'], ['codex', 'second-opinion']])
  expect(uses('[[agent]]\nname = "claude"\nuse = "off"\n[[agent]]\nname = "codex"\nuse = "everything"')).toEqual([['codex', 'everything']])
  expect(uses('[[agent]]\nname = "claude"\nuse = "off"')).toEqual([])
})
test('an agent comes with its models, its prices and the way to start it', () => {
  const text = `[[agent]]\nname = "claude"\nmodels = { mid = "m" }\n[[agent]]\nname = "mine"\nuse = "everything"\nprices = { mid = { in = 1, out = 2 } }\n${MINE}`
  expect(agentErrors(settings(text))).toEqual([])
  expect(agentsInUse(settings(text))).toEqual([
    { name: 'claude', use: 'everything', models: { mid: 'm' }, prices: {}, command: null },
    { name: 'mine', use: 'everything', models: {}, prices: { mid: { in: 1, out: 2 } }, command: ['/x/mine', 'a'] },
  ])
})
test.each([
  ['[[agent]]\nname = "cladue"\nuse = "off"', 'there is no agent cladue'],
  ['[[agent]]\nname = "codex"\n[[agent]]\nname = "codex"\nuse = "everything"', 'codex is there twice'],
  // Only a built-in agent has a default.
  [`[[agent]]\nname = "mine"\n${MINE}`, 'mine needs `use`'],
  // Otherwise nobody knows which of the two the entry means.
  ['[[agent]]\nname = "claude"\n[[plugin]]\nname = "claude"\ncommand = ["/x/mine"]', 'claude comes with the program'],
  ['[[agent]]\nname = "codex"\nuse = "off"\n[[plugin]]\nname = "codex"\ncommand = ["/x/mine"]', 'codex comes with the program'],
])('%j is an error', (text, message) =>
  expect(agentErrors(settings(text)).join('\n')).toContain(message))

test('a plugin with the name of a built-in agent is fine while no agent entry uses that name', () =>
  expect(agentErrors(settings('[[plugin]]\nname = "claude"\ncommand = ["/x/mine"]'))).toEqual([]))

const RESOLVER = ['--import', join(import.meta.dirname, '../fakes/resolve-ts.mjs')]
const FLAGS = process.execArgv
let started: PluginHandle | null = null
afterEach(async () => {
  process.execArgv = FLAGS
  await started?.stop()
  started = null
})
const startOne = async (over: Pick<AgentTarget, 'name' | 'command'>): Promise<PluginHandle> => {
  const handle = startAgent({ use: 'everything', models: {}, prices: {}, ...over }, () => {})
  started = handle
  await isUp(handle)
  return handle
}
test.each(['claude', 'codex'])('the built-in agent %s starts as a plugin from the program itself', async (name) => {
  // The program starts it with its own flags, and here those are what lets Node run the sources.
  process.execArgv = RESOLVER
  expect((await startOne({ name, command: null })).hello).toMatchObject({ kind: 'agent', name })
})
test("an outsider's plugin starts with its own command", async () => {
  const command = [process.execPath, ...RESOLVER, join(import.meta.dirname, '../fakes/plugin.ts'), 'serve', 'agent']
  expect((await startOne({ name: 'mine', command })).hello).toMatchObject({ kind: 'agent', name: 'fake', version: '1.2.3' })
})
