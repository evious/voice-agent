import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"

/**
 * Copilot's own transcript.
 *
 * VS Code writes every chat turn to
 * `<User>/workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/*.jsonl`.
 * The format is internal, but it is the only way to reach the last answer
 * without a focused response, so it is read defensively: every failure returns
 * undefined and the caller falls back.
 */

interface TranscriptRecord {
  type?: string
  data?: { content?: unknown }
}

/** Every assistant message with text, in order. */
export function parseTranscript(raw: string): string[] {
  const messages: string[] = []

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const record = JSON.parse(line) as TranscriptRecord
      if (record.type !== "assistant.message") continue
      const content = record.data?.content
      if (typeof content === "string" && content.trim()) messages.push(content.trim())
    } catch {
      // Copilot writes the last line while streaming: a broken line is normal.
    }
  }

  return messages
}

export interface TranscriptAnswer {
  text: string
  updatedAt: number
}

async function newestTranscript(storageRoot: string): Promise<{ file: string; mtime: number } | undefined> {
  let entries
  try {
    entries = await readdir(storageRoot, { withFileTypes: true })
  } catch {
    return undefined
  }

  let newest: { file: string; mtime: number } | undefined

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const transcripts = path.join(storageRoot, entry.name, "GitHub.copilot-chat", "transcripts")

    let files: string[]
    try {
      files = await readdir(transcripts)
    } catch {
      continue
    }

    for (const name of files) {
      if (!name.endsWith(".jsonl")) continue
      const file = path.join(transcripts, name)
      try {
        const info = await stat(file)
        if (!newest || info.mtimeMs > newest.mtime) newest = { file, mtime: info.mtimeMs }
      } catch {
        // Removed between readdir and stat.
      }
    }
  }

  return newest
}

/** Last answer plus when it was written, so callers can compare agents. */
export async function latestCopilotAnswerEntry(
  userDir: string,
): Promise<TranscriptAnswer | undefined> {
  const newest = await newestTranscript(path.join(userDir, "workspaceStorage"))
  if (!newest) return undefined

  try {
    const text = parseTranscript(await readFile(newest.file, "utf8")).at(-1)
    return text ? { text, updatedAt: newest.mtime } : undefined
  } catch {
    return undefined
  }
}

/** Last answer in the most recently updated chat session, if any. */
export async function latestCopilotAnswer(userDir: string): Promise<string | undefined> {
  return (await latestCopilotAnswerEntry(userDir))?.text
}
