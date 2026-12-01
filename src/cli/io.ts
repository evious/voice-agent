import { createInterface } from "node:readline/promises"

/** Everything a command needs from the outside world, injectable for tests. */
export interface Io {
  out(text: string): void
  err(text: string): void
  env: NodeJS.ProcessEnv
  isTTY: boolean
  readStdin(): Promise<string>
  confirm(question: string): Promise<boolean>
  /** Resolves when the user presses Enter. Only meaningful on a TTY. */
  waitForEnter(): Promise<void>
}

export function processIo(): Io {
  return {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    env: process.env,
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    readStdin: async () => await readAll(process.stdin),
    confirm: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const answer = await rl.question(question)
        return /^y(es)?$/i.test(answer.trim())
      } finally {
        rl.close()
      }
    },
    waitForEnter: async () => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        await new Promise<void>((resolve) => rl.once("line", () => resolve()))
      } finally {
        rl.close()
      }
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
