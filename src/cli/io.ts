import { createInterface } from "node:readline"

/** Everything a command needs from the outside world, injectable for tests. */
export interface Io {
  out(text: string): void
  err(text: string): void
  env: NodeJS.ProcessEnv
  isTTY: boolean
  readStdin(): Promise<string>
  confirm(question: string): Promise<boolean>
  /** Ask for a free-form answer (menu). */
  ask(question: string): Promise<string>
  /** Resolves when the user presses Enter. Only meaningful on a TTY. */
  waitForEnter(): Promise<void>
}

export function processIo(): Io {
  const write = (text: string): void => {
    process.stdout.write(text)
  }

  // One readline for the whole session, with a line queue.
  //
  // With piped input, readline emits every buffered line immediately; without
  // the queue, lines that arrive between two questions are lost and the menu
  // silently ignores them.
  let reader: ReturnType<typeof createInterface> | undefined
  let closed = false
  const buffered: string[] = []
  let waiter: ((line: string) => void) | undefined

  const iface = (): ReturnType<typeof createInterface> => {
    if (!reader) {
      // `output` is required in terminal mode: without it readline takes the
      // terminal into raw mode and neither echoes keys nor recognises Enter.
      reader = createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: Boolean(process.stdin.isTTY),
      })
      reader.on("line", (line) => {
        if (waiter) {
          const resolve = waiter
          waiter = undefined
          resolve(line)
        } else {
          buffered.push(line)
        }
      })
      reader.once("close", () => {
        closed = true
        if (waiter) {
          const resolve = waiter
          waiter = undefined
          resolve("")
        }
      })
    }
    return reader
  }

  const nextLine = async (): Promise<string> => {
    const queued = buffered.shift()
    if (queued !== undefined) return queued
    if (closed) return ""
    iface()
    return await new Promise<string>((resolve) => {
      waiter = resolve
    })
  }

  const ask = async (prompt: string): Promise<string> => {
    write(prompt)
    return await nextLine()
  }

  return {
    out: write,
    err: (text) => process.stderr.write(text),
    env: process.env,
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    readStdin: async () => await readAll(process.stdin),
    confirm: async (prompt) => /^y(es)?$/i.test((await ask(prompt)).trim()),
    ask,
    waitForEnter: async () => {
      await nextLine()
    },
  }
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer))
  }
  return Buffer.concat(chunks).toString("utf8")
}
