// The words of a notice: short sentences that name the repo and PR, and say what to do.
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import { safeText } from '../shared/safe-text.js'

export interface NoticeText {
  readonly title: string
  readonly body: string
}

const text = z.object({ title: z.string(), body: z.string() })

const plain = (words: string): string => safeText(words.replace(/\s+/g, ' ').trim())
const sentence = (words: string): string => (/[.!?]$/.test(words) ? words : `${words}.`)

const ofProblem = (e: JournalEvent, name: string, reason: string): NoticeText => {
  // The status tells no more of the program itself. The doctor says how to repair it.
  const ofRepo = e.pr === null ? 'babysit status' : `babysit why ${name}`
  const command = e.repo === '' ? 'babysit doctor' : ofRepo
  return { title: `${name === '' ? 'babysit' : name} has a problem`, body: `${reason} For more, run: ${command}` }
}

export const textOf = (e: JournalEvent): NoticeText => {
  const name = plain(e.pr === null ? e.repo : `${e.repo}#${e.pr}`)
  const reason = sentence(plain(e.reason))
  switch (e.type) {
    case 'question.asked':
      return { title: `${name} needs your answer`, body: `${reason} To answer, run: babysit questions` }
    case 'limit.reached':
      return {
        title: `${plain(e.repo)} reached its spending limit for today`,
        body: `${reason} No new agent job starts there until tomorrow. To allow more, raise daily_limit_usd in config.toml.`,
      }
    case 'config.invalid':
      return { title: 'The config of babysit has an error', body: `${reason} Correct the file. It applies without a restart.` }
    case 'repo.problem':
    case 'program.problem':
      return ofProblem(e, name, reason)
    case 'summary.ready': {
      const { title, body } = text.parse(e.data)
      return { title: plain(title), body: body.split('\n').map(safeText).join('\n') }
    }
    default:
      return { title: name === '' ? plain(e.type) : `${name}: ${plain(e.type)}`, body: reason }
  }
}
