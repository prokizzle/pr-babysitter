// Turns messages into lines and a stream of bytes back into lines.

export const MAX_LINE_BYTES = 64 * 1024 * 1024
// Enough to find the ID of a message whose line is too long.
const START_BYTES = 1000
const NEWLINE = 0x0a

export class LineTooLong extends Error {
  constructor(maxBytes: number) {
    super(`The message is longer than ${maxBytes} bytes`)
  }
}

export const encodeLine = (message: unknown, maxBytes = MAX_LINE_BYTES): string => {
  const line = JSON.stringify(message)
  if (Buffer.byteLength(line) > maxBytes) throw new LineTooLong(maxBytes)
  return `${line}\n`
}

export interface LineReaderOptions {
  // Gets every line that is not blank.
  readonly onLine: (line: string) => void
  // Gets the start of a line that is too long, as soon as that is known. The rest is thrown away.
  readonly onTooLong: (start: string) => void
  readonly maxBytes?: number | undefined
}

// The returned function takes the bytes as they arrive. They are decoded per line, because a chunk can
// end inside a character.
export const createLineReader = ({ onLine, onTooLong, maxBytes = MAX_LINE_BYTES }: LineReaderOptions) => {
  let parts: readonly Buffer[] = []
  let size = 0
  let isDropping = false

  const add = (part: Buffer): void => {
    if (isDropping) return
    parts = [...parts, part]
    size += part.length
    if (size <= maxBytes) return
    const start = Buffer.concat(parts).toString('utf8', 0, START_BYTES)
    isDropping = true
    parts = []
    onTooLong(start)
  }
  const endLine = (): void => {
    const line = Buffer.concat(parts).toString('utf8')
    const isComplete = !isDropping
    parts = []
    size = 0
    isDropping = false
    if (isComplete && line.trim() !== '') onLine(line.replace(/\r$/, ''))
  }

  return (chunk: Buffer): void => {
    let from = 0
    for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, from)) {
      add(chunk.subarray(from, end))
      endLine()
      from = end + 1
    }
    if (from < chunk.length) add(chunk.subarray(from))
  }
}
