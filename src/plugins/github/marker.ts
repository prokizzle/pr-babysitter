// The hidden mark at the end of what the program writes. With it the program finds its own words again.
import { GhError } from './gh.js'

// Only at the end, because a person who quotes the program's comment writes below it.
const AT_END = /<!-- babysit:([^\s<>]+) -->\s*$/
const ANYWHERE = /<!--\s*babysit:[^\n]*?-->/g
const SAFE_ID = /^(?!.*--)[^\s<>]+$/

export const markerIn = (body: string): string | null => AT_END.exec(body)?.[1] ?? null

const mark = (actionId: string): string => `<!-- babysit:${actionId} -->`

// In a description, where others may have written below it.
export const hasMarker = (body: string, actionId: string): boolean => body.includes(mark(actionId))

// A mark inside the text itself would be somebody else's.
export const withMarker = (text: string, actionId: string): string => {
  if (!SAFE_ID.test(actionId)) throw new GhError(`"${actionId}" cannot be used as an action ID`)
  return `${text.replace(ANYWHERE, '').trimEnd()}\n\n${mark(actionId)}`
}
