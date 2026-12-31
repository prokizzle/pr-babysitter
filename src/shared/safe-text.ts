// Makes text of others harmless for a terminal or a log.

// Control characters, invisible ones such as those that turn the writing direction, and line ends.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

// One line, with each such character written out.
export const safeText = (s: string): string =>
  s.replace(UNPRINTABLE, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`)

const escapeUnits = (character: string): string =>
  Array.from({ length: character.length }, (_, i) => `\\u${character.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')

// JSON on one line that holds the original text. JSON itself lets some of these characters through.
export const safeJson = (value: unknown): string => JSON.stringify(value).replace(UNPRINTABLE, escapeUnits)
