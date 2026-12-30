import { expect, test } from 'vitest'
import { readLogin } from '../../../src/plugins/codex/login.js'
import type { Ended } from '../../../src/shared/agent-program.js'

const said = (over: Partial<Ended>) => readLogin({ isLate: false, code: 0, stdout: '', stderr: '', answer: null, ...over })

test('a login is there when the check ends well', () => expect(said({})).toEqual({ ok: true, problems: [] }))
test('a check that hangs says that it took too long, whatever it said before', () => {
  for (const stderr of ['', 'Not logged in\n']) {
    const { ok, problems } = said({ isLate: true, code: null, stderr })
    expect(ok).toBe(false)
    expect(problems).toEqual([{ what: 'codex took too long to say whether it is logged in', fix: expect.stringContaining('codex login status') }])
  }
})
test.each(['stdout', 'stderr'] as const)('no login on %s says how to log in', (where) =>
  expect(said({ code: 1, [where]: 'Not logged in\n' })).toMatchObject({ ok: false, problems: [{ fix: 'Run: codex login' }] }))
test('any other answer is not handed on, because it can hold a part of a key', () => {
  const report = said({ code: 2, stderr: 'the key decoy is odd' })
  expect(report).toMatchObject({ ok: false, problems: [{ fix: 'Update Codex' }] })
  expect(JSON.stringify(report)).not.toContain('decoy')
})
