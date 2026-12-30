import { expect, test } from 'vitest'
import { readLogin } from '../../../src/plugins/claude/login.js'
import type { Ended } from '../../../src/shared/agent-program.js'

const said = (over: Partial<Ended>) => readLogin({ isLate: false, code: 0, stdout: '', stderr: '', answer: null, ...over })

test('a login is there when claude says so', () => expect(said({ stdout: '{"loggedIn":true}' })).toEqual({ ok: true, problems: [] }))
test('a check that hangs says that it took too long, whatever it said before', () => {
  for (const stdout of ['', '{"loggedIn":false}', '{"loggedIn":true}'])
    expect(said({ isLate: true, code: null, stdout })).toEqual({
      ok: false,
      problems: [{ what: 'claude took too long to say whether it is logged in', fix: expect.stringContaining('claude auth status') }],
    })
})
test('no login says how to log in', () =>
  expect(said({ code: 1, stdout: '{"loggedIn":false}' })).toMatchObject({ ok: false, problems: [{ fix: 'Run: claude auth login' }] }))
test('any other answer is not handed on, because it says who the owner is', () => {
  for (const stdout of ['decoy@example.com', '{"email":"decoy@example.com"}']) {
    const report = said({ stdout })
    expect(report).toMatchObject({ ok: false, problems: [{ fix: 'Update Claude Code' }] })
    expect(JSON.stringify(report)).not.toContain('decoy')
  }
})
