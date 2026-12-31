import { describe, expect, test } from 'vitest'
import { readResult } from '../../../src/plugins/claude/result.js'

const ended = (stdout: unknown, over: Partial<Parameters<typeof readResult>[0]> = {}) =>
  readResult({ isLate: false, code: 0, stdout: typeof stdout === 'string' ? stdout : `${JSON.stringify(stdout)}\n`, stderr: '', answer: null, ...over })
const said = (over: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, ...over })
const failed = (over: object = {}) => ended(said({ is_error: true, ...over }), { code: 1 })

test('the output is the structured one, whatever it is', () => {
  expect(ended(said({ result: 'text', structured_output: { a: 1 } }))).toEqual({ ok: true, output: { a: 1 }, usd: 0.5, tokens: null })
  expect(ended(said({ structured_output: null }))).toMatchObject({ ok: true, output: null })
})

describe('a failure', () => {
  test.each<[string, string, object]>([
    ['the budget', 'budget', { subtype: 'error_max_budget_usd', terminal_reason: 'budget_exhausted', errors: ['Reached maximum budget ($0.0001)'] }],
    ['a missing login', 'login', { result: 'Not logged in · Please run /login' }],
    ['a login that ended', 'login', { result: 'Failed to authenticate: OAuth token revoked. Log in again.' }],
    ['a login that is refused', 'login', { api_error_status: 401, result: 'API Error: 401' }],
    ['a usage limit', 'unavailable', { api_error_status: 429, result: "You've hit your session limit" }],
    ['a service with too much to do', 'unavailable', { api_error_status: 529, result: 'API Error: Overloaded' }],
    ['an error of the service', 'unavailable', { api_error_status: 500, result: 'API Error: 500' }],
    ['a service that cannot be reached', 'unavailable', { api_error_status: null, result: 'API Error: Unable to connect to API (ECONNREFUSED)' }],
    ['a request that the service does not take', 'crash', { api_error_status: 400, result: 'API Error: 400' }],
    ['no output that fits the schema', 'bad_output', { subtype: 'error_max_structured_output_retries', errors: ['no valid output'] }],
    ['an error with an output', 'crash', { result: 'API Error: 500', structured_output: { a: 1 } }],
  ])('%s gives %s, with its text and cost', (_, why, over) => {
    const { result = '', errors = [result] } = over as { readonly result?: string; readonly errors?: readonly string[] }
    expect(failed(over)).toEqual({ ok: false, why, detail: errors[0], usd: 0.5, tokens: null })
  })
  test('without any text still says something', () =>
    expect(failed({ subtype: 'error_during_execution' })).toMatchObject({ why: 'crash', detail: 'error_during_execution' }))
  test('a success without a structured output is bad output, also if its text is JSON', () =>
    expect(ended(said({ result: '{"a":1}' }))).toMatchObject({ ok: false, why: 'bad_output', usd: 0.5 }))
  test('words about a login in the text of a success are none', () =>
    expect(ended(said({ result: 'Not logged in', structured_output: {} }))).toMatchObject({ ok: true }))
  test.each(['', 'text', '{"structured_output":{}}', '[1]', 'null', '{"type":"result","is_error":"no"}'])('no result in %j is bad output with code 0, and else a crash', (stdout) => {
    expect(ended(stdout)).toMatchObject({ ok: false, why: 'bad_output', usd: null })
    expect(ended(stdout, { code: 3, stderr: 'oops\n' })).toMatchObject({ ok: false, why: 'crash', detail: expect.stringContaining('oops'), usd: null })
    expect(ended(stdout, { code: null })).toMatchObject({ why: 'crash', detail: expect.stringMatching(/\w/) })
  })
  test('two results are not one: nobody can tell which one is real', () => {
    const two = [said({ structured_output: 1 }), said({ structured_output: 2 })].map((r) => JSON.stringify(r)).join('\n')
    expect(ended(two)).toMatchObject({ why: 'bad_output', detail: expect.stringContaining('more than one result'), usd: null })
    expect(ended(two, { code: 1 })).toMatchObject({ why: 'crash', detail: expect.stringContaining('more than one result') })
    expect(ended('')).toMatchObject({ why: 'bad_output', detail: 'it printed no result' })
  })
  test('without any error text, the end of what it printed says why', () => {
    const token = ['ghp', 'x1'.repeat(18)].join('_')
    const stdout = `${'long '.repeat(10_000)}out of memory, ${token}\n`
    for (const [code, why, how] of [[1, 'crash', 'code 1'], [0, 'bad_output', 'no result']] as const) {
      const { detail } = ended(stdout, { code }) as { readonly detail: string }
      expect(ended(stdout, { code })).toMatchObject({ why })
      expect(detail).toContain(how)
      expect(detail).toMatch(/out of memory, \[redacted\]$/)
      expect(detail.length).toBeLessThan(3000)
    }
    expect(ended(stdout, { code: 1, stderr: 'the reason' })).toMatchObject({ detail: expect.not.stringContaining('memory') })
  })
  test('a success of a program that failed is a crash', () =>
    expect(ended(said({ structured_output: {} }), { code: 1 })).toMatchObject({ why: 'crash', usd: 0.5 }))
  test('too late is too late, with the cost if it is known', () => {
    expect(ended('', { isLate: true, code: null })).toMatchObject({ why: 'time', usd: null })
    expect(ended(said({ structured_output: {} }), { isLate: true })).toMatchObject({ why: 'time', usd: 0.5 })
  })
  test('holds no secret and is not long', () => {
    const token = ['ghp', 'x1'.repeat(18)].join('_')
    const { detail } = ended('', { code: 1, stderr: `${'long '.repeat(10_000)}${token}` }) as { readonly detail: string }
    expect(detail.length).toBeLessThan(3000)
    expect(detail).toMatch(/^it ended with code 1, and it printed no result\n[^]*\[redacted\]$/)
  })
})
