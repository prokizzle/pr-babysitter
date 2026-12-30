// What a notifier plugin is asked, and what its answers must look like.
import { z } from 'zod'
import type { Notifier } from '../core/ports.js'
import { CHECK, type MethodsOf } from './messages.js'

export type { Checkable, CheckReport, Nothing, Notice, Notifier } from '../core/ports.js'

export const NOTIFIER_METHODS: MethodsOf<Notifier> = {
  check: CHECK,
  notify: {
    params: z.object({ event: z.string().min(1), title: z.string(), body: z.string(), data: z.unknown() }),
    result: z.object({}),
  },
}
