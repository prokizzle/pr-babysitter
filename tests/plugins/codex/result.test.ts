import { describe, expect, test } from 'vitest'
import { readResult, saysNoModel } from '../../../src/plugins/codex/result.js'

type Input = Parameters<typeof readResult>[0]
const USAGE = { input_tokens: 20, cached_input_tokens: 8, cache_write_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 4 }
const DONE = { type: 'turn.completed', usage: USAGE }
const lines = (...events: readonly unknown[]) => events.map((e) => `${JSON.stringify(e)}\n`).join('')
const ended = (over: Partial<Input> = {}) =>
  readResult({ isLate: false, code: 0, stdout: lines({ type: 'thread.started', thread_id: 'x' }, DONE), stderr: 'Reading prompt from stdin...\n', answer: '{"a":1}', ...over })
const turnFailed = (message: string) => ended({ code: 1, answer: null, stdout: lines({ type: 'error', message: 'Reconnecting... 2/5 (x)' }, { type: 'turn.failed', error: { message } }) })

test('the output is what the answer file holds, with the tokens of the turn and no dollars', () => {
  expect(ended()).toEqual({ ok: true, output: { a: 1 }, usd: null, tokens: { in: 20, out: 10 } })
  expect(ended({ answer: 'null' })).toMatchObject({ ok: true, output: null })
})
test('the last count of tokens is the whole one', () =>
  expect(ended({ stdout: lines(DONE, { ...DONE, usage: { ...USAGE, input_tokens: 50 } }) })).toMatchObject({ tokens: { in: 50, out: 10 } }))
test.each(['', 'text\n[1]\nnull\n', lines({ type: 'turn.completed' }), lines({ ...DONE, usage: { input_tokens: -1, output_tokens: 'x' } })])('without a count that can be read, there is an output and no count: %j', (stdout) =>
  expect(ended({ stdout })).toEqual({ ok: true, output: { a: 1 }, usd: null, tokens: null }))
// A command prints what it wants, but only inside an event.
test('what a command printed is no event', () => {
  const printed = { type: 'item.completed', item: { type: 'command_execution', aggregated_output: lines({ type: 'turn.failed', error: { message: '401 Unauthorized' } }) } }
  expect(ended({ stdout: lines(printed, DONE) })).toMatchObject({ ok: true, tokens: { in: 20 } })
})

describe('a failure', () => {
  test.each([
    ['unexpected status 401 Unauthorized: Missing bearer or basic authentication in header', 'login'],
    ['Your access token could not be refreshed. Please log out and sign in again.', 'login'],
    ['Not logged in', 'login'],
    ['unexpected status 400 Bad Request: no such model', 'crash'],
  ])('of the turn has its text: %s gives %s', (message, why) =>
    expect(turnFailed(message)).toEqual({ ok: false, why, detail: message, usd: null, tokens: null }))
  test.each([
    "You've hit your usage limit.",
    'exceeded retry limit, last status: 429 Too Many Requests',
    'Quota exceeded. Check your plan and billing details.',
    'Selected model is at capacity. Please try a different model.',
    'unexpected status 503 Service Unavailable',
    'stream disconnected before completion',
  ])('of the service says nothing about the job, and costs nothing if no model answered: %s', (message) => {
    const failure = { type: 'turn.failed', error: { message } }
    expect(turnFailed(message)).toEqual({ ok: false, why: 'unavailable', detail: message, usd: 0, tokens: null })
    const worked = { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'x' } }
    expect(ended({ code: 1, answer: null, stdout: lines(worked, failure) })).toMatchObject({ why: 'unavailable', usd: null, tokens: null })
    expect(ended({ code: 1, answer: null, stdout: lines({ ...worked, type: 'item.started' }, failure) })).toMatchObject({ usd: null })
    expect(ended({ code: 1, answer: null, stdout: lines(DONE, failure) })).toMatchObject({ why: 'unavailable', usd: null, tokens: { in: 20, out: 10 } })
  })
  test('of a turn counts also with code 0 and an answer', () =>
    expect(ended({ stdout: lines(DONE, { type: 'turn.failed', error: { message: 'broken' } }) })).toMatchObject({ ok: false, why: 'crash', tokens: { in: 20, out: 10 } }))
  test('of the program has its code and its last words, also with an answer', () => {
    expect(ended({ code: 3, stderr: 'oops\n', stdout: '' })).toEqual({ ok: false, why: 'crash', detail: 'it ended with code 3\noops', usd: null, tokens: null })
    expect(ended({ code: null })).toMatchObject({ why: 'crash', detail: expect.stringContaining('signal') })
  })
  test('of the program before any turn has the last error that it told', () =>
    expect(ended({ code: 1, answer: null, stdout: lines({ type: 'error', message: 'the config is wrong' }) })).toMatchObject({ why: 'crash', detail: 'the config is wrong' }))
  test.each([null, '', '  \n', 'text', '{"a":'])('to give an answer is bad output: %j', (answer) =>
    expect(ended({ answer })).toMatchObject({ ok: false, why: 'bad_output', detail: expect.stringMatching(/answer/), tokens: { in: 20, out: 10 } }))
  test('to end in time says so, with what it waited for', () => {
    expect(ended({ isLate: true, code: null })).toEqual({ ok: false, why: 'time', detail: 'it did not end within its time limit', usd: null, tokens: { in: 20, out: 10 } })
    const stdout = lines({ type: 'error', message: 'Reconnecting... waiting for network' })
    expect(ended({ isLate: true, code: null, stdout })).toMatchObject({ why: 'time', detail: expect.stringContaining('waiting for network') })
  })
  test('holds no secret and is not long', () => {
    const token = ['ghp', 'x1'.repeat(18)].join('_')
    for (const result of [turnFailed(`${'long '.repeat(10_000)}${token}`), ended({ code: 1, stdout: '', stderr: `${'long '.repeat(10_000)}${token}` })]) {
      const { detail } = result as { readonly detail: string }
      expect(detail.length).toBeLessThan(3000)
      expect(detail).toMatch(/\[redacted\]$/)
    }
  })
})

describe('that the model is not there', () => {
  const failing = (message: string, ...before: readonly unknown[]): Input =>
    ({ isLate: false, code: 1, answer: null, stderr: '', stdout: lines(...before, { type: 'turn.failed', error: { message } }) })
  const UNSUPPORTED = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."
  test.each([
    UNSUPPORTED,
    `{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"${UNSUPPORTED}"}}`,
    'stream disconnected before completion: The model `gpt-6.3-astra` does not exist or you do not have access to it.',
    'unexpected status 404 Not Found: {"error":{"code":"model_not_found"}}',
    'Model not found gpt-6.3-astra',
  ])('is seen before anything has worked: %s', (message) => {
    expect(saysNoModel(failing(message))).toBe(true)
    expect(saysNoModel({ ...failing(''), stdout: lines({ type: 'error', message }) })).toBe(true)
  })
  test('is not seen in another failure, after work was done, or without a failure', () => {
    for (const message of ['Selected model is at capacity. Please try a different model.', "You've hit your usage limit.", '401 Unauthorized'])
      expect(saysNoModel(failing(message)), message).toBe(false)
    expect(saysNoModel(failing(UNSUPPORTED, { type: 'item.completed', item: { type: 'reasoning' } }))).toBe(false)
    expect(saysNoModel({ ...failing(UNSUPPORTED), isLate: true })).toBe(false)
    expect(saysNoModel({ isLate: false, code: 0, answer: '{}', stderr: '', stdout: lines({ type: 'error', message: UNSUPPORTED }, DONE) })).toBe(false)
  })
})
