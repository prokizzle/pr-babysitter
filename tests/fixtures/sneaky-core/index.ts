import 'side-effect'
import type {
  Thing,
} from 'multi-line'
export * from '../outside'
export const lazy = () => import('dynamic')
export const computed = (name: string) => import(`./${name}.js`)
export const old = require('required')
export { local } from './local.js'
