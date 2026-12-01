import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { latestCopilotAnswer, parseTranscript } from "../src/core/transcript.js"

const sandboxes: string[] = []

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const line = (type: string, data: Record<string, unknown>): string => JSON.stringify({ type, data })

describe("parseTranscript", () => {
  it("keeps assistant messages in order", () => {
    const raw = [
      line("user.message", { content: "hola" }),
      line("assistant.message", { content: "primera" }),
      line("assistant.message", { content: "segunda" }),
    ].join("\n")

    expect(parseTranscript(raw)).toEqual(["primera", "segunda"])
  })

  it("skips empty assistant messages and other events", () => {
    const raw = [
      line("assistant.turn_start", { turnId: "1" }),
      line("assistant.message", { content: "   " }),
      line("tool.execution_start", { name: "voice_dictate" }),
      line("assistant.message", { content: "respuesta" }),
    ].join("\n")

    expect(parseTranscript(raw)).toEqual(["respuesta"])
  })

  it("tolerates a half-written last line", () => {
    const raw = `${line("assistant.message", { content: "completa" })}\n{"type":"assistant.mess`
    expect(parseTranscript(raw)).toEqual(["completa"])
  })

  it("returns nothing for empty input", () => {
    expect(parseTranscript("")).toEqual([])
  })
})

describe("latestCopilotAnswer", () => {
  async function makeUserDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-transcript-"))
    sandboxes.push(dir)
    return dir
  }

  async function writeSession(
    userDir: string,
    hash: string,
    name: string,
    lines: string[],
  ): Promise<string> {
    const dir = path.join(userDir, "workspaceStorage", hash, "GitHub.copilot-chat", "transcripts")
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, name)
    await writeFile(file, lines.join("\n"), "utf8")
    return file
  }

  it("returns the last answer of the most recently updated session", async () => {
    const userDir = await makeUserDir()
    const oldFile = await writeSession(userDir, "aaa", "old.jsonl", [
      line("assistant.message", { content: "antigua" }),
    ])
    const newFile = await writeSession(userDir, "bbb", "new.jsonl", [
      line("assistant.message", { content: "primera" }),
      line("assistant.message", { content: "la última" }),
    ])

    const past = new Date(Date.now() - 60_000)
    await utimes(oldFile, past, past)

    expect(await latestCopilotAnswer(userDir)).toBe("la última")
    expect(newFile).toContain("new.jsonl")
  })

  it("returns undefined when there is no chat history", async () => {
    const userDir = await makeUserDir()
    expect(await latestCopilotAnswer(userDir)).toBeUndefined()
  })

  it("ignores transcripts with no assistant text", async () => {
    const userDir = await makeUserDir()
    await writeSession(userDir, "ccc", "empty.jsonl", [
      line("user.message", { content: "hola" }),
    ])
    expect(await latestCopilotAnswer(userDir)).toBeUndefined()
  })
})
