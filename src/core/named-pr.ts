// Which PR of this repo a comment names. Any doubt means none: a wrong number would end a wait too early.

const LINK = /https?:\/\/\S+/gi
// A number with `#`, with all that stands right before it, such as the name of another repo.
const NUMBERED = /(\S?)#(\d+)/g
// Such as acme/api/pull/12, or a ticket of another system.
const OTHER = /\/\d+|\b[A-Z][A-Z0-9]*-\d+/
const BEFORE_A_NAME = /[\w/.-]/

// `url` is that of any PR of this repo. null as well if the comment names more than one, or anything of another place.
export const onlyPrNamedIn = (body: string, url: string): number | null => {
  const ofRepo = url.replace(/\d+$/, '').toLowerCase()
  const inLinks = (body.match(LINK) ?? []).map((link) =>
    link.toLowerCase().startsWith(ofRepo) ? /^\d+/.exec(link.slice(ofRepo.length))?.[0] : undefined)
  const rest = body.replace(LINK, ' ')
  const inText = [...rest.matchAll(NUMBERED)].map(([, before = '', digits]) => (BEFORE_A_NAME.test(before) ? undefined : digits))
  const [only, ...others] = new Set([...inLinks, ...inText])
  return only === undefined || others.length > 0 || OTHER.test(rest) ? null : Number(only)
}
