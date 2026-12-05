import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const distMcp = fileURLToPath(new URL("../dist/mcp.js", import.meta.url))
const built = existsSync(distMcp)

/** Text content blocks are JSON payloads; parse the first one. */
function payload(result: unknown): Record<string, unknown> {
  const content = (result as { content?: Array<{ type: string; text: string }> }).content
  const first = content?.[0]
  if (!first || first.type !== "text") throw new Error("tool result had no text content")
  return JSON.parse(first.text) as Record<string, unknown>
}

function cleanEnv(overrides: Record<string, string>): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  return { ...base, ...overrides }
}

describe.skipIf(!built)("mcp server", () => {
  let client: Client
  let sandbox: string

  beforeEach(async () => {
    sandbox = await mkdtemp(path.join(os.tmpdir(), "voice-agent-mcp-"))

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [distMcp],
      env: cleanEnv({
        VOICE_AGENT_HOME: sandbox,
        // No real audio in CI: never try to play anything.
        VOICE_AGENT_PLAYER: process.execPath,
        // Deterministic: an empty cache must fail instead of downloading 65 MB.
        VOICE_AGENT_NO_DOWNLOAD: "1",
      }),
      stderr: "ignore",
    })

    client = new Client({ name: "voice-agent-test", version: "0.0.0" })
    await client.connect(transport)
  })

  afterEach(async () => {
    await client.close()
    await rm(sandbox, { recursive: true, force: true })
  })

  it("advertises the voice tools", async () => {
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "voice_config_get",
      "voice_config_set",
      "voice_dictate",
      "voice_doctor",
      "voice_install",
      "voice_speak",
      "voice_stop",
    ])
  })

  it("describes the tools so an agent knows when to use them", async () => {
    const { tools } = await client.listTools()
    for (const tool of tools) {
      expect((tool.description ?? "").length).toBeGreaterThan(40)
      expect(tool.inputSchema).toBeDefined()
    }
  })

  it("reports that nothing is playing", async () => {
    const result = await client.callTool({ name: "voice_stop", arguments: {} })
    expect(payload(result)).toEqual({ stopped: false, pid: null })
  })

  it("returns the doctor report", async () => {
    const result = await client.callTool({ name: "voice_doctor", arguments: {} })
    const report = payload(result)

    expect(typeof report.ok).toBe("boolean")
    expect(report.platform).toBe(process.platform)
    expect(report.dictation).toBeTypeOf("object")
    expect(Array.isArray(report.tools)).toBe(true)
    expect((report.paths as Record<string, unknown>).configFile).toContain(sandbox)
  })

  it("starts playback without blocking and accepts a stop afterwards", async (context) => {
    const spoken = (await client.callTool({
      name: "voice_speak",
      arguments: { text: "Hola, esto es una prueba.", voice: undefined },
    })) as { isError?: boolean }

    if (spoken.isError) {
      const error = payload(spoken)
      if (error.code === "NO_ENGINE" || error.code === "NO_VOICES") {
        context.skip(`no TTS engine on this machine (${String(error.code)})`)
        return
      }
      throw new Error(`voice_speak failed: ${JSON.stringify(error)}`)
    }

    const started = payload(spoken)
    expect(started.playing).toBe(true)
    expect(started.pid).toBeGreaterThan(0)
    expect(started.durationMs).toBeGreaterThan(0)

    const stopped = await client.callTool({ name: "voice_stop", arguments: {} })
    expect(typeof payload(stopped).stopped).toBe("boolean")
  })

  it("persists settings through voice_config_set", async () => {
    const updated = await client.callTool({
      name: "voice_config_set",
      arguments: { asr: "nemotron", model: "small-q5_1" },
    })

    const config = payload(updated)
    expect(config.asr).toBe("nemotron")
    expect(config.model).toBe("small-q5_1")

    const read = await client.callTool({ name: "voice_config_get", arguments: {} })
    expect(payload(read).asr).toBe("nemotron")
  })

  it("declares all four safety hints on every tool", async () => {
    const { tools } = await client.listTools()
    const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const

    for (const tool of tools) {
      const annotations = tool.annotations as Record<string, unknown> | undefined
      expect(annotations, tool.name).toBeDefined()
      for (const hint of hints) {
        expect(typeof annotations?.[hint], `${tool.name}.${hint}`).toBe("boolean")
      }
    }

    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    const annotationsOf = (name: string): Record<string, unknown> =>
      (byName[name]?.annotations ?? {}) as Record<string, unknown>

    expect(annotationsOf("voice_doctor").readOnlyHint).toBe(true)
    expect(annotationsOf("voice_config_get").readOnlyHint).toBe(true)
    expect(annotationsOf("voice_dictate").readOnlyHint).toBe(false)
    expect(annotationsOf("voice_stop").idempotentHint).toBe(true)
    expect(annotationsOf("voice_install").openWorldHint).toBe(true)
    expect(annotationsOf("voice_install").destructiveHint).toBe(false)
  })

  it("fails with an actionable error when the dictation engine is missing", async () => {
    const result = (await client.callTool({
      name: "voice_dictate",
      arguments: { maxSeconds: 3 },
    })) as { isError?: boolean; content: unknown }

    expect(result.isError).toBe(true)
    const error = payload(result)
    expect(error.code).toBe("NO_ENGINE")
    expect(String(error.nextStep)).toContain("models download")
  })

  it("validates arguments instead of crashing", async () => {
    const result = (await client.callTool({
      name: "voice_speak",
      arguments: { text: "" },
    })) as { isError?: boolean }

    expect(result.isError).toBe(true)
  })
})
