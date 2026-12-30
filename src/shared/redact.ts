// Finds secrets in text and takes them out before the text is stored, shown or published.

const HIDDEN = '[redacted]'

// Built from parts, so that no secret scanner takes this file for a key.
const KEY_WORDS = ['PRIVATE', 'KEY'].join(' ')
const PEM_KIND = ` [A-Z0-9 ]*${KEY_WORDS}(?: BLOCK)?-----`
// One without an end is cut off, so everything after it can be part of the key.
const PEM_KEY = new RegExp(`-----BEGIN${PEM_KIND}[\\s\\S]*?(?:-----END${PEM_KIND}|$)`, 'g')
const PEM_END = new RegExp(`-----END${PEM_KIND}$`)
const PEM_START = `-----BEGIN ${KEY_WORDS}-----`

// The escape character, also written out as in JSON, a shell or source code.
const ESC = String.raw`(?:\x1b|\\u001[bB]|\\x1[bB]|\\033|\\e)`

// An escape can end in a letter or digit, and a token can start right after it.
const ESCAPE_ENDS = [
  String.raw`${ESC}\[[0-?]*[ -/]*[@-~]`, // colour, cursor and modes
  String.raw`\[[<-?]?\d[\d;:]*[A-Za-z]`, // the same when its escape character is lost
  String.raw`${ESC}[ -/]*[0-Zcno]`, // character set, saved cursor, keypad, reset
  String.raw`\\(?:[nrtbfv]|[0-7]{1,3}|u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2})`,
  '%[0-9A-Fa-f]{2}',
].join('|')

// A token starts where no word goes on, or right after an escape.
const token = (source: string, flags = 'g', wordCharacters = 'A-Za-z0-9'): RegExp =>
  new RegExp(`(?:(?<![${wordCharacters}])|(?<=${ESCAPE_ENDS}))${source}`, flags)

const PATTERNS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ['PEM key', PEM_KEY],
  ['GitHub fine-grained token', token(String.raw`github_pat_\w{16,}`)],
  ['GitHub token', token(String.raw`gh[a-z]_[\w-]{16,}(?:\.[\w-]+)*`)],
  ['Anthropic key', token(String.raw`sk-ant-[\w-]{16,}`)],
  ['API key', token(String.raw`sk-(?!ant-)[\w-]{20,}`)],
  ['AWS key', token(String.raw`(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`)],
  ['Slack token', token(String.raw`xox[a-z]-[\w-]{10,}`)],
  // A short word after "Bearer" is only a token if it has a digit.
  ['bearer token', token(String.raw`Bearer\s+(?:(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}|[\w.~+/=-]{20,})`, 'gi')],
  // Without the hyphen here, a long run of false starts would take quadratic time.
  ['JSON web token', token(String.raw`eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*`, 'g', String.raw`\w-`)],
  ['login in a URL', /(?<=:\/\/)[^\s/:@]*:[^\s/]+(?=@)/g],
]

export const redact = (text: string): string =>
  PATTERNS.reduce((rest, [, pattern]) => rest.replace(pattern, HIDDEN), text)

// For text that arrives line by line, where a key can go on over many lines. Remembers whether one is
// open, so each stream needs its own. Gives null for a line that is only the rest of a key.
export const createLineRedactor = (): ((line: string) => string | null) => {
  let isInKey = false
  return (line) => {
    const wasInKey = isInKey
    const text = wasInKey ? `${PEM_START}${line}` : line
    const lastKey = text.match(PEM_KEY)?.at(-1)
    isInKey = lastKey !== undefined && !PEM_END.test(lastKey)
    const rest = redact(text)
    return wasInKey && rest.trim() === HIDDEN ? null : rest
  }
}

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
