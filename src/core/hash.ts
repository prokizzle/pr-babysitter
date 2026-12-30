// SHA-256 in plain code, because the core may not use the platform's. For IDs, not for secrets.

type State = readonly [number, number, number, number, number, number, number, number]

const ROUNDS = 64
const BLOCK_BYTES = 64
const WORD_BYTES = 4
const WORD = 2 ** 32

const isPrime = (n: number): boolean => {
  for (let d = 2; d * d <= n; d += 1) if (n % d === 0) return false
  return true
}
// The 64th prime is 311.
const PRIMES = Array.from({ length: 310 }, (_, i) => i + 2).filter(isPrime)

// The standard takes its constants from the fractions of roots of the first primes.
const fraction = (x: number): number => Math.floor((x % 1) * WORD)

// 32-bit words. A DataView, because reading one never gives undefined.
const words = (count: number, values: readonly number[]): DataView => {
  const view = new DataView(new ArrayBuffer(count * WORD_BYTES))
  values.forEach((value, i) => view.setUint32(i * WORD_BYTES, value))
  return view
}
const word = (view: DataView, i: number): number => view.getUint32(i * WORD_BYTES)

const CONSTANTS = words(ROUNDS, PRIMES.map((p) => fraction(Math.cbrt(p))))
const START: State = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]

const rotate = (x: number, by: number): number => (x >>> by) | (x << (32 - by))

const round = ([a, b, c, d, e, f, g, h]: State, input: number): State => {
  const mixed = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)
  const first = h + mixed + ((e & f) ^ (~e & g)) + input
  const second = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))
  return [(first + second) | 0, a, b, c, (d + first) | 0, e, f, g]
}

const schedule = (message: DataView, block: number): DataView => {
  const w = words(ROUNDS, Array.from({ length: 16 }, (_, i) => word(message, block * 16 + i)))
  for (let i = 16; i < ROUNDS; i += 1) {
    const early = word(w, i - 15)
    const late = word(w, i - 2)
    const mixedEarly = rotate(early, 7) ^ rotate(early, 18) ^ (early >>> 3)
    const mixedLate = rotate(late, 17) ^ rotate(late, 19) ^ (late >>> 10)
    w.setUint32(i * WORD_BYTES, word(w, i - 16) + mixedEarly + word(w, i - 7) + mixedLate)
  }
  return w
}

const add = (x: State, y: State): State => [
  (x[0] + y[0]) | 0, (x[1] + y[1]) | 0, (x[2] + y[2]) | 0, (x[3] + y[3]) | 0,
  (x[4] + y[4]) | 0, (x[5] + y[5]) | 0, (x[6] + y[6]) | 0, (x[7] + y[7]) | 0,
]

// The text, a 1 bit, zeros, and the length in bits.
const padded = (text: string): DataView => {
  const bytes = new TextEncoder().encode(text)
  const size = Math.ceil((bytes.length + 9) / BLOCK_BYTES) * BLOCK_BYTES
  const all = new Uint8Array(size)
  all.set(bytes)
  all.set([0x80], bytes.length)
  const view = new DataView(all.buffer)
  view.setUint32(size - 8, Math.floor((bytes.length * 8) / WORD))
  view.setUint32(size - 4, bytes.length * 8)
  return view
}

export const sha256 = (text: string): string => {
  const message = padded(text)
  let state = START
  for (let block = 0; block < message.byteLength / BLOCK_BYTES; block += 1) {
    const w = schedule(message, block)
    let next = state
    for (let i = 0; i < ROUNDS; i += 1) next = round(next, word(CONSTANTS, i) + word(w, i))
    state = add(state, next)
  }
  return state.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('')
}

const isPlainObject = (value: unknown): value is object => {
  if (typeof value !== 'object' || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// JSON turns a Map into {} and NaN into null, so two different values would get the same text.
const sorted = (value: unknown): unknown => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  // Unlike `map`, this does not pass over gaps.
  if (Array.isArray(value)) return Array.from(value, (item: unknown) => sorted(item))
  if (!isPlainObject(value))
    throw new TypeError(`not plain JSON: ${Object.prototype.toString.call(value)}`)
  const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1))
  return Object.fromEntries(entries.map(([key, item]) => [key, sorted(item)]))
}

// The same text for the same value, whatever the order of its keys. Throws if the value is not plain JSON.
export const canonical = (value: unknown): string => JSON.stringify([sorted(value)])
