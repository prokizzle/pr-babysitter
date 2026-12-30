// Finds secrets in text and takes them out before the text is stored, shown or published.

const HIDDEN = '[redacted]'

// Built from parts, so that no secret scanner takes this file for a key.
const PEM_KIND = ` [A-Z0-9 ]*${['PRIVATE', 'KEY'].join(' ')}(?: BLOCK)?-----`

const PATTERNS: readonly (readonly [name: string, pattern: RegExp])[] = [
  // One without an end is cut off, so everything after it can be part of the key.
  ['PEM key', new RegExp(`-----BEGIN${PEM_KIND}[\\s\\S]*?(?:-----END${PEM_KIND}|$)`, 'g')],
  ['GitHub fine-grained token', /(?<![A-Za-z0-9])github_pat_\w{16,}/g],
  ['GitHub token', /(?<![A-Za-z0-9])gh[a-z]_[\w-]{16,}(?:\.[\w-]+)*/g],
  ['Anthropic key', /(?<![A-Za-z0-9])sk-ant-[\w-]{16,}/g],
  ['API key', /(?<![A-Za-z0-9])sk-(?!ant-)[\w-]{20,}/g],
  ['AWS key', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g],
  ['Slack token', /(?<![A-Za-z0-9])xox[a-z]-[\w-]{10,}/g],
  // A short word after "Bearer" is only a token if it has a digit.
  ['bearer token', /\bBearer\s+(?:(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}|[\w.~+/=-]{20,})/gi],
  ['JSON web token', /(?<![\w-])eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g],
  ['login in a URL', /(?<=:\/\/)[^\s/:@]*:[^\s/]+(?=@)/g],
]

export const redact = (text: string): string =>
  PATTERNS.reduce((rest, [, pattern]) => rest.replace(pattern, HIDDEN), text)

// The names of the patterns that were found, never the values.
export const findSecrets = (text: string): readonly string[] => {
  const found = PATTERNS.reduce(
    ({ rest, names }, [name, pattern]) => {
      const next = rest.replace(pattern, HIDDEN)
      return { rest: next, names: next === rest ? names : [...names, name] }
    },
    { rest: text, names: [] as readonly string[] },
  )
  return found.names
}
