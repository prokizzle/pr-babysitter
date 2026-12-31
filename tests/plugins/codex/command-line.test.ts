import { parse } from 'smol-toml'
import { describe, expect, test } from 'vitest'
import type { AgentRun } from '../../../src/core/ports.js'
import { buildCodexArgs } from '../../../src/plugins/codex/command-line.js'
import { aRun } from '../../contract/agent.contract.js'

const FILES = { schema: '/own/schema.json', answer: '/own/answer.json', temporary: '/own/t' }
const argsFor = (over: Partial<AgentRun> = {}) => buildCodexArgs(aRun('/tree', over), FILES)
const valueOf = (args: readonly string[], name: string) => args[args.indexOf(name) + 1]
const FILESYSTEM = 'permissions.babysit.filesystem='
const filesystemOf = (args: readonly string[]) => parse(`v = ${args.find((a) => a.startsWith(FILESYSTEM))?.slice(FILESYSTEM.length)}`)['v']

const FIRST = ['exec', '--json', '--ephemeral', '--ignore-user-config', '--output-schema', '/own/schema.json', '-o', '/own/answer.json', '-C', '/tree']
const LAST = [
  '-c', 'skills.include_instructions=false', '-c', 'shell_environment_policy.ignore_default_excludes=true', '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks',
  '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'image_generation',
]

test('the whole command line of a job that writes', () =>
  expect(argsFor({ denyRead: ['/home/.ssh', '/home/.npmrc'] })).toEqual([
    ...FIRST,
    '-c', 'default_permissions="babysit"',
    '-c', 'permissions.babysit.filesystem={":root"="read",":workspace_roots"={"."="write"},"/home/.ssh"="deny","/home/.npmrc"="deny","/own/t"="write"}',
    '-c', 'features.network_proxy=true',
    '-c', 'permissions.babysit.network={enabled=true,allow_local_binding=true,domains={"*"="allow"}}',
    ...LAST,
  ]))
test('a job that writes can also write in the folders for package caches', () =>
  expect(filesystemOf(argsFor({ denyRead: ['/home/.ssh'], extraWritable: ['/cache'] }))).toEqual({
    ':root': 'read', ':workspace_roots': { '.': 'write' }, '/home/.ssh': 'deny', '/own/t': 'write', '/cache': 'write',
  }))
// It has a shell all the same, so the profile is all that stops it.
test.each([true, false])('a job that only reads can write nowhere, also with sandbox = %s', (sandbox) => {
  const args = argsFor({ writable: false, sandbox, denyRead: ['/home/.ssh'], extraWritable: ['/cache'] })
  expect(filesystemOf(args)).toEqual({ ':root': 'read', ':workspace_roots': { '.': 'read' }, '/home/.ssh': 'deny' })
  expect(args.join(' ')).not.toContain('"write"')
})
test('a job that writes gets its own temporary folder, but not the folder of the schema and the answer', () => {
  const open = Object.entries(filesystemOf(argsFor()) as object).filter(([, access]) => access === 'write')
  expect(open).toEqual([['/own/t', 'write']])
})
test('without a sandbox there is no profile', () =>
  expect(argsFor({ sandbox: false })).toEqual([...FIRST, '--sandbox', 'danger-full-access', ...LAST]))
// With both, the program ignores what may not be read, and says nothing.
test.each([[true, true], [true, false], [false, true], [false, false]])('writable %s, sandbox %s: either the profile or --sandbox, never both, and never the prompt', (writable, sandbox) => {
  const args = argsFor({ writable, sandbox, prompt: 'the prompt' })
  const hasProfile = args.some((a) => /permissions/.test(a))
  const hasSandbox = args.some((a) => /^(?:--sandbox|-s)\b|sandbox_/.test(a))
  expect({ hasProfile, hasSandbox }).toEqual(writable && !sandbox ? { hasProfile: false, hasSandbox: true } : { hasProfile: true, hasSandbox: false })
  expect(args.join(' ')).not.toMatch(/--dangerously|--add-dir|--approve|the prompt/)
})
test.each(['cheap', 'mid', 'strong'] as const)('for %s, a model is named only if the owner chose one', (tier) => {
  expect(argsFor({ tier })).not.toContain('-m')
  expect(valueOf(argsFor({ tier, model: 'gpt-x' }), '-m')).toBe('gpt-x')
})

describe('a path', () => {
  test.each(['/a b/c', '/a"b', "/a'b", '/a\\b', '/a{b}', '/a=b,c', '/é', '/a#b'])('with %j is closed as it is', (path) =>
    expect(filesystemOf(argsFor({ denyRead: [path] }))).toMatchObject({ [path]: 'deny' }))
  test('that is named twice is closed once: the program refuses a key that comes twice', () =>
    expect(filesystemOf(argsFor({ denyRead: ['/a', '/a'] }))).toMatchObject({ '/a': 'deny' }))
  // Seen with `codex sandbox`: what a pattern names is closed, and the path itself stays open.
  test.each(['relative/path', '~/.ssh', ':root', '/a/*', '/a/[b]', '/a/b?', '/a/b\nc', '/a/\x7f'])('that is a pattern or not absolute is an error: %j', (path) => {
    expect(() => argsFor({ denyRead: ['/fine', path] })).toThrow('cannot be')
    expect(() => argsFor({ denyRead: ['/fine'], extraWritable: [path] })).toThrow('cannot be')
  })
  // The more exact path wins, so this would open it again.
  test.each(['/home/.config/gh', '/home/.config/gh/cache', '/home/.config/gh/'])('that is closed cannot be opened again by %s', (path) => {
    expect(() => argsFor({ denyRead: ['/home/.config/gh'], extraWritable: [path] })).toThrow('inside a closed one')
    expect(() => buildCodexArgs(aRun(path, { denyRead: ['/home/.config/gh'] }), FILES)).toThrow('inside a closed one')
  })
  test('beside a closed one, or around it, is fine', () =>
    expect(filesystemOf(argsFor({ denyRead: ['/home/.config/gh'], extraWritable: ['/home/.config', '/home/.config/gh2'] })))
      .toMatchObject({ '/home/.config/gh': 'deny', '/home/.config': 'write', '/home/.config/gh2': 'write' }))
})
// Seen with `codex exec`: a rule of the owner that allows a command takes it out of the sandbox, unless a path is closed.
test('without any closed path, no job starts in the sandbox', () => {
  expect(() => argsFor({ denyRead: [] })).toThrow('at least one')
  expect(argsFor({ denyRead: [], sandbox: false })).toContain('danger-full-access')
})

// It can write nowhere but in what is opened, so a folder that must stay as it is needs no rule, only a look.
describe('a folder that nothing may change', () => {
  const denyWrite = ['/clone/.git']
  test('is not among those that are open', () =>
    expect(filesystemOf(argsFor({ denyWrite, extraWritable: ['/cache'] }))).toEqual(filesystemOf(argsFor({ extraWritable: ['/cache'] }))))
  test.each(['/clone', '/clone/.git', '/clone/.git/worktrees'])('is an error if %s is open', (open) => {
    expect(() => argsFor({ denyWrite, extraWritable: [open] })).toThrow('must not be changed')
    expect(() => buildCodexArgs(aRun(open, { denyWrite }), FILES)).toThrow('must not be changed')
  })
  test('is no error for a job that only reads', () =>
    expect(() => buildCodexArgs(aRun('/clone', { denyWrite, writable: false }), FILES)).not.toThrow())
})
