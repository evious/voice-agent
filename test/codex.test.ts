import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  codexHome,
  ensureCodexMcpConfig,
  latestCodexAnswer,
  parseCodexRollout,
} from "../src/core/codex.js"

const sandboxes: string[] = []

async function sandbox(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-codex-"))
  sandboxes.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const taskComplete = (message: string): string =>
  JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: message } })

describe("codexHome", () => {
  it("uses USERPROFILE on Windows", () => {
    expect(codexHome("win32", { USERPROFILE: "C:\\Users\\u" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\.codex")
  })

  it("uses the home directory elsewhere", () => {
    expect(codexHome("linux", {}, "/home/u")).toBe("/home/u/.codex")
  })
})

describe("parseCodexRollout", () => {
  it("returns the last completed answer", () => {
    const raw = [
      taskComplete("primera"),
      JSON.stringify({ type: "event_msg", payload: { type: "token_count" } }),
      taskComplete("segunda"),
    ].join("\n")

    expect(parseCodexRollout(raw)).toBe("segunda")
  })

  it("ignores other events and empty messages", () => {
    const raw = [
      JSON.stringify({ type: "session_meta", payload: {} }),
      taskComplete("   "),
      JSON.stringify({ type: "response_item", payload: { text: "no" } }),
    ].join("\n")

    expect(parseCodexRollout(raw)).toBeUndefined()
  })

  it("tolerates a half-written last line", () => {
    expect(parseCodexRollout(`${taskComplete("ok")}\n{"type":"event_m`)).toBe("ok")
  })
})

describe("latestCodexAnswer", () => {
  it("reads the newest rollout in the sessions tree", async () => {
    const home = await sandbox()
    const older = path.join(home, "sessions", "2026", "01", "01")
    const newer = path.join(home, "sessions", "2026", "02", "02")
    await import("node:fs/promises").then((fs) => fs.mkdir(older, { recursive: true }))
    await import("node:fs/promises").then((fs) => fs.mkdir(newer, { recursive: true }))

    await writeFile(path.join(older, "rollout-1.jsonl"), taskComplete("antigua"))
    const recent = path.join(newer, "rollout-2.jsonl")
    await writeFile(recent, taskComplete("reciente"))

    const future = new Date(Date.now() + 60_000)
    await import("node:fs/promises").then((fs) => fs.utimes(recent, future, future))

    const answer = await latestCodexAnswer(home)
    expect(answer?.text).toBe("reciente")
    expect(answer?.updatedAt).toBeGreaterThan(0)
  })

  it("returns undefined without sessions", async () => {
    expect(await latestCodexAnswer(await sandbox())).toBeUndefined()
  })
})

describe("ensureCodexMcpConfig", () => {
  it("creates config.toml with the server", async () => {
    const home = await sandbox()
    const result = await ensureCodexMcpConfig(home)

    expect(result.changed).toBe(true)
    const raw = await readFile(path.join(home, "config.toml"), "utf8")
    expect(raw).toContain("[mcp_servers.voice-agent]")
    expect(raw).toContain("voice-agent-mcp")
  })

  it("preserves existing settings and makes a backup", async () => {
    const home = await sandbox()
    const file = path.join(home, "config.toml")
    await writeFile(file, 'model = "gpt-5.3-codex"\n')

    const result = await ensureCodexMcpConfig(home)
    const raw = await readFile(file, "utf8")

    expect(raw).toContain('model = "gpt-5.3-codex"')
    expect(raw).toContain("[mcp_servers.voice-agent]")
    expect(result.backup).toBeDefined()
    expect((await readdir(home)).some((name) => name.includes(".bak-"))).toBe(true)
  })

  it("is idempotent", async () => {
    const home = await sandbox()
    await ensureCodexMcpConfig(home)
    const second = await ensureCodexMcpConfig(home)

    expect(second.changed).toBe(false)
    const raw = await readFile(path.join(home, "config.toml"), "utf8")
    expect(raw.match(/\[mcp_servers\.voice-agent\]/g)).toHaveLength(1)
  })
})
