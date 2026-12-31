import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { versionOfNode } from '../../src/shared/node-version.js'

let folder: string | null = null
afterEach(() => { if (folder !== null) rmSync(folder, { recursive: true }); folder = null })

const program = (body: string): string => {
  folder = mkdtempSync(join(tmpdir(), 'babysit-node-'))
  const file = join(folder, 'node')
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

test('the Node that runs here says its version', async () => {
  expect(await versionOfNode(process.execPath)).toBe(process.versions.node)
})
test.each([
  ['ends with an error', 'exit 3', 'it ended with code 3'],
  ['says something else', 'echo hello', 'it is no Node'],
])('a program that %s has none', async (_, body, reason) => {
  await expect(versionOfNode(program(body))).rejects.toThrow(reason)
})
test('one that does not end is ended', async () => {
  await expect(versionOfNode(program('exec sleep 60'), 300)).rejects.toThrow('it did not answer')
})
test('one that is not there has none', async () => {
  await expect(versionOfNode('/nowhere/node')).rejects.toThrow('ENOENT')
})
