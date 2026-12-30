// Requests to wait that stand on the PR itself: in its title, its labels and its description. Code finds them, without an
// agent, so only fixed words count. They can only stop a merge, so a stranger gains nothing by writing them.
import type { PrFacts } from './facts.js'
import { oneLine } from './text.js'

const LONGEST_QUOTE = 100
const APART = '[^\\p{L}\\p{N}]+'
const DO_NOT_MERGE = `(?:do${APART}not|don[^\\p{L}\\p{N}\\s]?t)${APART}merge\\b|dnm\\b`
const IN_TITLE = new RegExp(`\\b(?:${DO_NOT_MERGE})`, 'iu')
// Such as `[WIP]`.
const WIP_FIRST = /^[^\p{L}\p{N}]*wip\b/iu
// Such as `> **Do not merge**`.
const FIRST_IN_LINE = new RegExp(`^[^\\p{L}\\p{N}]*(?:${DO_NOT_MERGE})`, 'iu')

// The forge does not show these comments, and templates explain themselves in them. By hand, because an expression could
// take very long for a text that was made for that.
const withoutComments = (body: string): string => {
  let shown = ''
  let from = 0
  for (;;) {
    const start = body.indexOf('<!--', from)
    const end = start === -1 ? -1 : body.indexOf('-->', start)
    // One without an end can be shown.
    if (end === -1) return shown + body.slice(from)
    shown += body.slice(from, start)
    from = end + 3
  }
}

// `Do Not Merge` and `do_not_merge` are the same label. One of signs only stays as it is.
const nameOf = (label: string): string => {
  const words = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
  return words === '' ? label.trim() : words
}

const quoted = (text: string): string => `"${oneLine(text).slice(0, LONGEST_QUOTE)}"`

export const writtenHolds = ({ title, labels, body }: PrFacts, holdLabels: readonly string[]): readonly string[] => {
  const names = new Set(holdLabels.map(nameOf))
  const line = withoutComments(body).split(/[\r\n]+/).find((l) => FIRST_IN_LINE.test(l))
  return [
    ...(IN_TITLE.test(title) || WIP_FIRST.test(title) ? [`the title asks to wait: ${quoted(title)}`] : []),
    ...(labels.ok ? labels.value : []).filter((l) => names.has(nameOf(l))).map((l) => `the label ${quoted(l)} asks to wait`),
    ...(line === undefined ? [] : [`the description asks to wait: ${quoted(line)}`]),
  ]
}
