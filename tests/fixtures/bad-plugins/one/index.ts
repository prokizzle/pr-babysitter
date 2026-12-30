import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import { helper } from './helper.js'
import { message } from '../../../../src/protocol/messages.js'
import { redact } from '../../../../src/shared/redact.js'
import { other } from '../two/index.js'
import { decide } from '../../../../src/core/decide.js'
export const templated = (name: string) => import(`../${name}/index.js`)
export const joined = (name: string) => import('./sub/' + name)
