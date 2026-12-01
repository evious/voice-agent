import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { DEFAULT_CONFIG } from "../src/core/config.js"
import { appPaths, ensureAppDirs, type AppPaths } from "../src/core/paths.js"
import { synthesizeText } from "../src/core/tts.js"
import type { PlatformAdapter, SpeechAdapter, Voice } from "../src/core/types.js"

const sandboxes: string[] = []

async function sandbox(): Promise<AppPaths> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-tts-"))
  sandboxes.push(dir)
  return await ensureAppDirs(appPaths({ VOICE_AGENT_HOME: dir }, process.platform))
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const systemVoice: Voice = { id: "es", name: "System Spanish", language: "es", engine: "system" }
const piperVoice: Voice = { id: "es_ES-davefx-medium", name: "Piper Spanish", language: "es", engine: "piper" }

function speechAdapter(engine: "system" | "piper", voice: Voice): SpeechAdapter {
  return {
    engine,
    listVoices: async () => [voice],
    synthesize: async (options) => ({
      file: options.outFile,
      engine,
      voice: options.voice,
      durationMs: 1_000,
    }),
  }
}

function makeAdapter(options: { piper?: boolean } = {}): PlatformAdapter {
  const adapter: PlatformAdapter = {
    name: "test",
    speech: {
      engine: "system",
      listVoices: async () => [systemVoice, { id: "ja", name: "System Japanese", language: "ja", engine: "system" }],
      synthesize: async (synthOptions) => ({
        file: synthOptions.outFile,
        engine: "system",
        voice: synthOptions.voice,
        durationMs: 1_000,
      }),
    },
    player: async () => ({ command: "true", args: [] }),
    locale: async () => "es-ES",
  }
  if (options.piper) adapter.piper = speechAdapter("piper", piperVoice)
  return adapter
}

describe("synthesizeText engine resolution", () => {
  it("uses piper for auto when it is installed", async () => {
    const paths = await sandbox()
    const output = await synthesizeText(paths, makeAdapter({ piper: true }), {
      text: "Hola",
      config: { ...DEFAULT_CONFIG, language: "es" },
    })

    expect(output.result.engine).toBe("piper")
    expect(output.voice.id).toBe("es_ES-davefx-medium")
    expect(output.hint).toBeUndefined()
  })

  it("falls back to the system voice with a hint when downloads are disabled", async () => {
    const paths = await sandbox()
    const output = await synthesizeText(paths, makeAdapter(), {
      text: "Hola",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
    })

    expect(output.result.engine).toBe("system")
    expect(output.hint).toContain("downloads are disabled")
  })

  it("explains when there is no piper voice for the language", async () => {
    const paths = await sandbox()
    const output = await synthesizeText(paths, makeAdapter(), {
      text: "Hola",
      config: { ...DEFAULT_CONFIG, language: "ja" },
    })

    expect(output.result.engine).toBe("system")
    expect(output.hint).toContain("No piper voice")
  })

  it("respects an explicit system engine and does not download", async () => {
    const paths = await sandbox()
    const output = await synthesizeText(paths, makeAdapter(), {
      text: "Hola",
      config: { ...DEFAULT_CONFIG, language: "es" },
      engine: "system",
    })

    expect(output.result.engine).toBe("system")
    expect(output.hint).toBeUndefined()
  })

  it("rejects the edge engine with an actionable message", async () => {
    const paths = await sandbox()
    const failure = await synthesizeText(paths, makeAdapter(), {
      text: "Hola",
      config: { ...DEFAULT_CONFIG, language: "es" },
      engine: "edge",
    }).then(
      () => null,
      (error: unknown) => error as { code?: string },
    )

    expect(failure?.code).toBe("NO_ENGINE")
  })
})
