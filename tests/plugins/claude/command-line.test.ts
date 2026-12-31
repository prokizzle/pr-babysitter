import { describe, expect, test } from 'vitest'
import type { AgentRun } from '../../../src/core/ports.js'
import { buildClaudeArgs } from '../../../src/plugins/claude/command-line.js'
import { aRun, SCHEMA } from '../../contract/agent.contract.js'

const argsFor = (over: Partial<AgentRun> = {}) => buildClaudeArgs(aRun('/tree', over))
const valueOf = (args: readonly string[], name: string) => args[args.indexOf(name) + 1]
const settingsFor = (over: Partial<AgentRun> = {}) => JSON.parse(valueOf(argsFor(over), '--settings') ?? '')

test('the whole command line of a job that writes', () => {
  expect(argsFor({ limitUsd: 0.4, denyRead: ['/home/.ssh'], extraWritable: ['/cache'], denyWrite: ['/clone/.git'] })).toEqual([
    '-p', '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA), '--model', 'haiku', '--max-budget-usd', '0.4',
    '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--settings', expect.any(String),
    '--tools', 'Read,Grep,Glob,Bash,Edit,Write', '--permission-mode', 'acceptEdits',
  ])
  expect(settingsFor({ denyRead: ['/home/.ssh'], extraWritable: ['/cache'], denyWrite: ['/clone/.git'] })).toEqual({
    disableAllHooks: true,
    // One slash alone would mean "relative to the settings".
    permissions: { allow: ['Bash'], deny: ['Read(//home/.ssh)', 'Read(//home/.ssh/**)', 'Edit(//clone/.git)', 'Edit(//clone/.git/**)'] },
    sandbox: {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: ['/home/.ssh'], allowWrite: ['/cache'], denyWrite: ['/clone/.git'] },
      network: { allowedDomains: ['*'], allowLocalBinding: true },
    },
  })
})
test('a job that only reads has no shell, no tool that writes and no rule that allows one', () => {
  const args = argsFor({ writable: false })
  expect(valueOf(args, '--tools')).toBe('Read,Grep,Glob')
  expect(args).not.toContain('--permission-mode')
  expect(settingsFor({ writable: false }).permissions.allow).toEqual([])
})
// The program does not know the newest draft, and then refuses to start.
test('the schema goes without the name of its draft', () => {
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...SCHEMA }
  expect(JSON.parse(valueOf(argsFor({ schema }), '--json-schema') ?? '')).toEqual(SCHEMA)
})
test('without a sandbox, nothing else changes', () => {
  const { sandbox, ...others } = settingsFor()
  expect(settingsFor({ sandbox: false })).toEqual({ ...others, sandbox: { ...sandbox, enabled: false } })
})
test.each([[true, true], [true, false], [false, true], [false, false]])('writable %s, sandbox %s: never a flag that opens everything, and never the prompt', (writable, sandbox) => {
  const all = argsFor({ writable, sandbox, prompt: 'the prompt' }).join(' ')
  expect(all).not.toMatch(/--bare|bypassPermissions|dangerously|the prompt/)
})

describe('the model', () => {
  test.each([['cheap', 'haiku'], ['mid', 'sonnet'], ['strong', 'opus']] as const)('for %s is %s', (tier, model) =>
    expect(valueOf(argsFor({ tier }), '--model')).toBe(model))
  test('is the one that the owner chose, if there is one', () =>
    expect(valueOf(argsFor({ tier: 'mid', model: 'claude-x' }), '--model')).toBe('claude-x'))
})

// In a rule these have a meaning, so the rule would close another path. A path that stays open must not go unnoticed.
test.each(['relative/path', '~/.ssh', '/a/*', '/a/[b]', '/a/b?', '/a/(b)', '/a/{b}', '/a/b\\c', '/a/!b', '/a/b\nc'])('a path that no rule can close is an error: %j', (path) => {
  expect(() => argsFor({ denyRead: ['/fine', path] })).toThrow('cannot be closed')
  expect(() => argsFor({ denyWrite: ['/fine', path] })).toThrow('cannot be closed')
})
test('the git folder of the clone stays closed for writing in every job, also in one without a sandbox', () => {
  for (const over of [{ writable: false }, { writable: true }, { writable: true, sandbox: false }]) {
    const { permissions, sandbox } = settingsFor({ ...over, denyWrite: ['/clone/.git'] })
    expect(permissions.deny).toContain('Edit(//clone/.git/**)')
    expect(sandbox.filesystem.denyWrite).toEqual(['/clone/.git'])
  }
})
