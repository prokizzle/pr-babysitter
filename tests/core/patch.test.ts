import { expect, test } from 'vitest'
import { hunksOf } from '../../src/core/patch.js'

test('a hunk has its old and its new side', () =>
  expect(hunksOf('@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n@@ -9 +9 @@\n+e')).toEqual([
    { removed: ['b'], added: ['c'], before: [{ text: 'a', isChanged: false }, { text: 'b', isChanged: true }, { text: 'd', isChanged: false }], after: [{ text: 'a', isChanged: false }, { text: 'c', isChanged: true }, { text: 'd', isChanged: false }] },
    { removed: [], added: ['e'], before: [], after: [{ text: 'e', isChanged: true }] },
  ]))
test('lines that start like a header are lines of the file', () =>
  expect(hunksOf('--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- old\n+++ new\n')).toMatchObject([{ removed: ['-- old'], added: ['++ new'] }]))
test('a patch that is only a header has no hunks', () => {
  expect(hunksOf('diff --git a/x b/y\nrename from x\nrename to y\n')).toEqual([])
  expect(hunksOf('')).toEqual([])
})
