import { describe, expect, test } from 'vitest'
import { createLineRedactor, findSecrets, redact } from '../../src/shared/redact.js'

// Joined from parts, so that no secret scanner stops this file.
const join = (...parts: readonly string[]) => parts.join('')
const RANDOM = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5'
const LINE = '-----'
const pem = (kind: string) =>
  [join(LINE, 'BEGIN ', kind, LINE), 'MIIEowIBAAKCAQEA', 'q8Zk', join(LINE, 'END ', kind, LINE)].join('\n')
const JWT = join('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0In0', '.', 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1g')

const SECRETS: readonly (readonly [name: string, secret: string])[] = [
  ['GitHub token', join('gh', 'p_', RANDOM)],
  ['GitHub token', join('gh', 'o_', RANDOM)],
  ['GitHub token', join('gh', 's_', RANDOM)],
  ['GitHub token', join('gh', 's_', '12345_', JWT)],
  ['GitHub fine-grained token', join('github', '_pat_', RANDOM, '_', RANDOM)],
  ['Anthropic key', join('sk', '-ant-', 'api03-', RANDOM)],
  ['API key', join('sk', '-', RANDOM)],
  ['API key', join('sk', '-proj-', RANDOM)],
  ['AWS key', join('AK', 'IA', 'IOSFODNN7EXAMPLE')],
  ['Slack token', join('xo', 'xb-', '123456789012-', RANDOM)],
  ['bearer token', join('Bear', 'er ', RANDOM)],
  ['bearer token', join('bear', 'er ', 'abc123def')],
  ['JSON web token', JWT],
  ['PEM key', pem(join('RSA PRIV', 'ATE KEY'))],
  ['PEM key', pem(join('PRIV', 'ATE KEY'))],
  ['PEM key', pem(join('PGP PRIV', 'ATE KEY BLOCK'))],
  ['PEM key', join(LINE, 'BEGIN PRIV', 'ATE KEY', LINE, '\nMIIE, cut off')],
]

// What coloured logs, JSON inside a string and encoded URLs put right before a secret.
const ESCAPES: readonly (readonly [name: string, escape: string])[] = [
  ['colour', '\x1b[32m'],
  ['bold and colour', '\x1b[1;33m'],
  ['short reset', '\x1b[m'],
  ['erase line', '\x1b[K'],
  ['show cursor', '\x1b[?25h'],
  ['character set', '\x1b(B'],
  ['colour in JSON', '\\u001b[32m'],
  ['short reset in JSON', '\\u001b[m'],
  ['colour without its escape character', '[32m'],
  ...['n', 'r', 't', 'b', 'f', 'v'].map((letter) => [`backslash ${letter}`, `\\${letter}`] as const),
  ['unicode escape', '\\u003d'],
  ['hex escape', '\\x3d'],
  ['colour with colons', '\x1b[38:5:1m'],
  ['key mode', '\x1b[>4m'],
  ['key mode without its escape character', '[>4m'],
  ['cursor shape', '\x1b[2 q'],
  ['save cursor', '\x1b7'],
  ['keypad mode', '\x1b='],
  ['full reset', '\x1bc'],
  ['save cursor in JSON', '\\u001b7'],
  ['save cursor in octal', '\\0337'],
  ['character set in JSON', '\\u001b(B'],
  ['octal escape', '\\075'],
  ['short octal escape', '\\0'],
  ['percent escape', '%3D'],
  ['percent escape in small letters', '%3d'],
]

describe('secrets', () => {
  test.each(SECRETS)('%s: found and removed', (name, secret) => {
    const text = `before (${secret}`
    expect(findSecrets(text)).toEqual([name])
    expect(redact(text)).toBe('before ([redacted]')
  })
  test.each(ESCAPES)('found and removed right after an escape: %s', (_, escape) => {
    for (const [name, secret] of SECRETS) {
      const text = `before${escape}${secret}`
      expect(findSecrets(text)).toEqual([name])
      expect(redact(text)).toBe(`before${escape}[redacted]`)
    }
  })
  test('keeps the text around them', () => {
    const [a, b] = [join('gh', 'p_', RANDOM), join('AK', 'IA', 'IOSFODNN7EXAMPLE')]
    expect(redact(`token=${a}, key="${b}"; ${a}.`)).toBe('token=[redacted], key="[redacted]"; [redacted].')
    expect(redact(`${pem(join('PRIV', 'ATE KEY'))}\nafter`)).toBe('[redacted]\nafter')
  })
  test('removes a login from a URL and keeps the host', () => {
    const url = (login: string) => join('https:/', '/', login, '@host.example/a?b=1')
    expect(redact(`git clone ${url('user:pass')} x`)).toBe(`git clone ${url('[redacted]')} x`)
    expect(redact(url(':p@ss'))).toBe(url('[redacted]'))
    expect(findSecrets(url('user:pass'))).toEqual(['login in a URL'])
  })
  test('names each kind once and never the value', () => {
    const a = join('gh', 'p_', RANDOM)
    expect(findSecrets(`${a} ${a} ${JWT}`)).toEqual(['GitHub token', 'JSON web token'])
  })
  test('redacting twice changes nothing more', () => {
    const once = redact(SECRETS.map(([, s]) => s).join('\n'))
    expect(redact(once)).toBe(once)
  })
  test('long hostile text takes well under a second', () => {
    const start = performance.now()
    for (const part of ['eyJ-', 'a.', '://', 'sk-', 'gh' + 'p_', '-----BEGIN ', 'Bearer ', '[1;', '1;', '%3DeyJ-', '\x1b[1;', '\x1b(', '\x1b////0', '\\0337eyJ-'])
      redact(part.repeat(50_000))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

test.each([
  '17b27411130f9a9ad498b1431c4e0ec6ec304c26',
  'the bearer of this message',
  'Bearer authentication is on',
  'task-force-of-the-long-named-people-1234567890',
  '[task-force-of-the-long-named-people-1234567890]',
  '[ask-the-long-named-people-1234567890]',
  String.raw`C:\task-force-of-the-long-named-people-1234567890`,
  '%20task-force-of-the-long-named-people-1234567890',
  '\x1b[32mtask-force-of-the-long-named-people-1234567890',
  '\x1b7task-force-of-the-long-named-people-1234567890',
  String.raw`\075task-force-of-the-long-named-people-1234567890`,
  'https://host.example:8080/a/b',
  'git@host.example:owner/repo.git',
  'mail olga@host.example: hello',
  'ghp_ is the start of a token',
  '',
])('leaves alone: %s', (text) => {
  expect(redact(text)).toBe(text)
  expect(findSecrets(text)).toEqual([])
})

describe('line by line', () => {
  const [begin = '', first = '', second = '', end = ''] = pem(join('PRIV', 'ATE KEY')).split('\n')
  test.each<[name: string, lines: readonly string[], expected: readonly (string | null)[]]>([
    ['a key over several lines', ['a', begin, first, second, end, 'b'], ['a', '[redacted]', null, null, null, 'b']],
    ['text around a key', [`a ${begin}`, first, `${end} b`, 'c'], ['a [redacted]', null, '[redacted] b', 'c']],
    ['a key that follows another at once', [begin, `${end}${begin}`, first, end, 'b'], ['[redacted]', '[redacted][redacted]', null, null, 'b']],
    ['a key on one line', [`${begin}${first}${end}`, 'b'], ['[redacted]', 'b']],
    ['a key without an end', [begin, first, 'b'], ['[redacted]', null, null]],
    ['an end without a key', [end, 'b'], [end, 'b']],
  ])('hides %s', (_, lines, expected) => expect(lines.map(createLineRedactor())).toEqual(expected))
  test('keeps each stream apart', () => {
    createLineRedactor()(begin)
    expect(createLineRedactor()('b')).toBe('b')
  })
})
