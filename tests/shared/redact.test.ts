import { describe, expect, test } from 'vitest'
import { findSecrets, redact } from '../../src/shared/redact.js'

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

describe('secrets', () => {
  test.each(SECRETS)('%s: found and removed', (name, secret) => {
    const text = `before (${secret}`
    expect(findSecrets(text)).toEqual([name])
    expect(redact(text)).toBe('before ([redacted]')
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
    for (const part of ['eyJ-', 'a.', '://', 'sk-', 'gh' + 'p_', '-----BEGIN ', 'Bearer '])
      redact(part.repeat(50_000))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

test.each([
  '17b27411130f9a9ad498b1431c4e0ec6ec304c26',
  'the bearer of this message',
  'Bearer authentication is on',
  'task-force-of-the-long-named-people-1234567890',
  'https://host.example:8080/a/b',
  'git@host.example:owner/repo.git',
  'mail olga@host.example: hello',
  'ghp_ is the start of a token',
  '',
])('leaves alone: %s', (text) => {
  expect(redact(text)).toBe(text)
  expect(findSecrets(text)).toEqual([])
})
