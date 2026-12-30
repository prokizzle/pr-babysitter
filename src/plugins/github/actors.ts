// People and bots, with one name for each wherever GitHub shows them.
import { z } from 'zod'
import type { Actor } from '../../protocol/forge.js'

// GitHub writes a bot's name with `[bot]` in some places and without in others. Here it always has it:
// no person's name can have brackets, so nobody can pass for a bot.
const BOT = '[bot]'

// Bots that GitHub also shows as "Copilot", by account ID.
const NAMES: ReadonlyMap<number, string> = new Map([
  [175_728_472, 'copilot-pull-request-reviewer'],
  [198_982_749, 'copilot-swe-agent'],
])

// Whoever deleted their account. Never has any rights.
export const GHOST: Actor = { login: 'ghost', kind: 'person', canWrite: false }

const botName = (login: string, id: number | null | undefined): string => {
  const name = NAMES.get(id ?? -1) ?? login
  return name.endsWith(BOT) ? name : `${name}${BOT}`
}
const bot = (login: string, id: number | null | undefined): Actor =>
  ({ login: botName(login, id), kind: 'bot', canWrite: false })
const person = (login: string): Actor => ({ login, kind: 'person', canWrite: false })

const login = z.string().min(1)

// As GraphQL gives them. null: the account was deleted.
export const graphqlAccount = z
  .object({ __typename: z.string(), login, databaseId: z.int().nullish() })
  .nullable()
export type GraphqlAccount = z.output<typeof graphqlAccount>

// `canWrite` is false until the rights are known.
export const actorOf = (account: GraphqlAccount): Actor => {
  if (account === null) return GHOST
  return account.__typename === 'Bot' ? bot(account.login, account.databaseId) : person(account.login)
}
export const graphqlActor = graphqlAccount.transform(actorOf)

// As the REST API gives them.
export const restActor = z
  .object({ login, id: z.int().optional(), type: z.string() })
  .nullable()
  .transform((a): Actor => {
    if (a === null) return GHOST
    return a.type === 'Bot' || a.login.endsWith(BOT) ? bot(a.login, a.id) : person(a.login)
  })
