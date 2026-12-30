// The notifier that shows a notification on the desktop. The program runs this file as a process of its own.
import type { CheckReport, Notice } from '../../protocol/notifier.js'
import { servePlugin } from '../../protocol/serve.js'
import { runProgram } from '../../shared/run-program.js'

const VERSION = '0.1.0'
const LIMIT_MS = 10_000

// Always the same: the text of a notice comes as an argument, so nothing in it can become script.
const SCRIPT = `on run argv
  display notification (item 2 of argv) with title (item 1 of argv)
end run
`

// macOS shows only the first lines of a long text, and keeps none of it. The program can show it whole.
const SUMMARY = 'summary.ready'
const bodyOf = ({ event, body }: Notice): string => (event === SUMMARY ? 'To read it, run: babysit summary' : body)

// The script comes from standard input. After the `-`, a text that starts with a hyphen is no option.
const osascript = (script: string, args: readonly string[], signal: AbortSignal): Promise<void> =>
  runProgram(['osascript', '-', ...args], { env: process.env, input: script, limitMs: LIMIT_MS, signal })

const check = async (signal: AbortSignal): Promise<CheckReport> => {
  try {
    await osascript('return\n', [], signal)
    return { ok: true, problems: [] }
  } catch (error) {
    const what = `Desktop notifications do not work: ${error instanceof Error ? error.message : String(error)}`
    return { ok: false, problems: [{ what, fix: 'osascript is a part of macOS, in /usr/bin. Check that PATH has that folder.' }] }
  }
}

servePlugin('notifier', 'macos', VERSION, {
  check: (_, signal) => check(signal),
  notify: async (notice, signal) => {
    await osascript(SCRIPT, [notice.title, bodyOf(notice)], signal)
    return {}
  },
})
