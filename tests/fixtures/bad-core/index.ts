import { z } from 'zod'
import { readFileSync } from 'node:fs'

export const read = (path: string) => z.string().parse(readFileSync(path, 'utf8'))
