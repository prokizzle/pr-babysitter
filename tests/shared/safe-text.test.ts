import { expect, test } from 'vitest'
import { safeJson, safeText } from '../../src/shared/safe-text.js'

const NASTY = 'a\u001b[2Jb\u001b]0;x\u0007c\nd\u202ee\u009bf'

test('control and invisible characters are written out, on one line', () => {
  expect(safeText(NASTY)).toBe('a\\u{1b}[2Jb\\u{1b}]0;x\\u{7}c\\u{a}d\\u{202e}e\\u{9b}f')
  expect(safeText('r\r\tz\u2028\u200b\u{e0041}')).toBe('r\\u{d}\\u{9}z\\u{2028}\\u{200b}\\u{e0041}')
})
test('other text stays as it is', () => expect(safeText('Zürich, 日本, 🎉 "x" \\')).toBe('Zürich, 日本, 🎉 "x" \\'))
test('JSON keeps the original, and holds no such character itself', () => {
  const json = safeJson({ title: `${NASTY}\u{e0041}` })
  expect(JSON.parse(json)).toEqual({ title: `${NASTY}\u{e0041}` })
  expect(safeText(json)).toBe(json)
})
