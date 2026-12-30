// The desktop notifier with a fake `osascript`. The real one is not in its PATH, so no test shows a notification.
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { notifierClient } from '../../../src/daemon/plugin-clients.js'
import { aNotice, notifierContract } from '../../contract/notifier.contract.js'
import { start } from '../../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../../..')
const COMMAND = [process.execPath, '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, 'src/plugins/macos/main.ts')]

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'babysit-macos-')) })
afterEach(() => rmSync(folder, { recursive: true }))

// Each call leaves the files `<n>.args`, with a zero byte after each argument, and `<n>.stdin`.
const install = (code = 0) => {
  const text = `#!/bin/sh
n=$(/bin/ls '${folder}' | /usr/bin/grep -c args)
for a in "$@"; do printf '%s\\0' "$a"; done > '${folder}'/$n.args
/bin/cat > '${folder}'/$n.stdin
exit ${code}
`
  writeFileSync(join(folder, 'osascript'), text)
  chmodSync(join(folder, 'osascript'), 0o755)
}
const calls = () =>
  readdirSync(folder).filter((name) => name.endsWith('.args')).toSorted().map((name) => ({
    args: readFileSync(join(folder, name), 'utf8').split('\0').slice(0, -1),
    script: readFileSync(join(folder, name.replace('args', 'stdin')), 'utf8'),
  }))
const notices = () => calls().filter(({ script }) => script.includes('display notification'))
const plugin = () => start(COMMAND, { PATH: folder })

notifierContract(() => {
  install()
  return {
    start: plugin,
    shown: () => notices().map(({ args }) => ({ title: args[1] ?? '', body: args[2] ?? '' })),
    breakIt: () => writeFileSync(join(folder, 'osascript'), '#!/bin/sh\necho "fake failure" >&2; exit 3\n'),
  }
})

test('the script is always the same, and the text is only in its arguments', async () => {
  install()
  const client = notifierClient(plugin())
  await client.notify(aNotice({ title: '"x"', body: 'y' }))
  await client.notify(aNotice({ title: 'other', body: 'z' }))
  expect(notices().map(({ args }) => args)).toEqual([['-', '"x"', 'y'], ['-', 'other', 'z']])
  const [first, second] = notices()
  expect(first?.script).toBe(second?.script)
  expect(first?.script).toContain('on run argv')
})
// The desktop shows only the first lines of a long text, and keeps none of it.
test('a summary is its title and the command that shows it', async () => {
  install()
  const client = notifierClient(plugin())
  await client.notify(aNotice({ event: 'summary.ready', title: 'Daily summary: 6 merged', body: 'Merged: a/app#1.\nHard calls decided: a/app#1: x.' }))
  expect(notices().map(({ args }) => args)).toEqual([['-', 'Daily summary: 6 merged', 'To read it, run: babysit summary']])
})
test('without osascript, the check says what is wrong', async () => {
  const report = await notifierClient(plugin()).check({})
  expect(report).toMatchObject({ ok: false, problems: [{ what: expect.stringContaining('osascript') }] })
  expect(existsSync(join(folder, '0.args'))).toBe(false)
})
