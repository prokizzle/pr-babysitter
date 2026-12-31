export const a = new Date
export const b = Date()
export const c = performance.now()
export const d = crypto.randomUUID()
import { randomUUID } from 'node:crypto'
export const e = fetch('https://example.test')
setTimeout(() => {}, 1)
setInterval(() => {}, 1)
setImmediate(() => {})
export const f = new Date()
export const g = (value: number) => new Date(value)
export const h = (value: string) => new Date (value).toISOString()
export const i = (prefetch: () => void) => prefetch()
