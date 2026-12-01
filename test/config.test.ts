import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  DEFAULT_CONFIG,
  baseLanguage,
  detectLocaleLanguage,
  loadConfig,
  resolveEngineEngine,
  resolveLanguage,
  saveConfig,
} from "../src/core/config.js"
import { appPaths } from "../src/core/paths.js"
import { VoiceError } from "../src/core/errors.js"

const sandboxes: string[] = []

async function sandbox(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-config-"))
  sandboxes.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("defaults", () => {
  it("keeps speech local and skips code", () => {
    expect(DEFAULT_CONFIG).toEqual({
      language: "auto",
      engine: "auto",
      voice: null,
      model: "base-q5_1",
      asr: "whisper",
      rate: 1,
      skipCode: true,
      silenceMs: 1_500,
      maxSeconds: 60,
      insert: "copy",
    })
  })
})

describe("loadConfig", () => {
  it("returns defaults when the file does not exist", async () => {
    const paths = appPaths({ VOICE_AGENT_HOME: await sandbox() }, process.platform)
    expect(await loadConfig(paths)).toEqual(DEFAULT_CONFIG)
  })

  it("fills in keys added in later versions", async () => {
    const dir = await sandbox()
    const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)
    await writeFile(paths.configFile, JSON.stringify({ language: "es" }), "utf8")

    const config = await loadConfig(paths)
    expect(config.language).toBe("es")
    expect(config.rate).toBe(1)
    expect(config.skipCode).toBe(true)
  })

  it("rejects invalid JSON with a CONFIG error", async () => {
    const dir = await sandbox()
    const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)
    await writeFile(paths.configFile, "{ nope", "utf8")

    const failure = await loadConfig(paths).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(VoiceError)
    expect((failure as VoiceError).code).toBe("CONFIG")
  })

  it("rejects out-of-range values", async () => {
    const dir = await sandbox()
    const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)
    await writeFile(paths.configFile, JSON.stringify({ rate: 9 }), "utf8")

    const failure = await loadConfig(paths).catch((error: unknown) => error)
    expect((failure as VoiceError).code).toBe("CONFIG")
    expect((failure as VoiceError).details?.issues).toBeDefined()
  })
})

describe("saveConfig", () => {
  it("round-trips through the file system", async () => {
    const dir = await sandbox()
    const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)

    await saveConfig(paths, { ...DEFAULT_CONFIG, voice: "es", rate: 1.5 })
    const loaded = await loadConfig(paths)

    expect(loaded.voice).toBe("es")
    expect(loaded.rate).toBe(1.5)
  })

  it("writes readable JSON", async () => {
    const dir = await sandbox()
    const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)
    await saveConfig(paths, DEFAULT_CONFIG)

    const raw = await readFile(paths.configFile, "utf8")
    expect(raw).toContain('"language": "auto"')
    expect(raw.endsWith("\n")).toBe(true)
  })
})

describe("language resolution", () => {
  it("reduces locales to their base language", () => {
    expect(baseLanguage("es-ES")).toBe("es")
    expect(baseLanguage("es_MX.UTF-8")).toBe("es")
    expect(baseLanguage("en")).toBe("en")
  })

  it("prefers the configured language", () => {
    expect(resolveLanguage({ language: "pt" }, { LANG: "es_ES.UTF-8" })).toBe("pt")
  })

  it("falls back to the OS locale", () => {
    expect(resolveLanguage({ language: "auto" }, { LANG: "es_ES.UTF-8" })).toBe("es")
    expect(resolveLanguage({ language: "auto" }, { LC_ALL: "en_US.UTF-8" })).toBe("en")
  })

  it("falls back to English when the locale is meaningless", () => {
    expect(resolveLanguage({ language: "auto" }, { LANG: "C" })).toBe("en")
    expect(detectLocaleLanguage({ LANG: "POSIX" })).toBeUndefined()
  })

  it("reads gettext's LANGUAGE list as a last resort", () => {
    expect(detectLocaleLanguage({ LANGUAGE: "es_ES:en" })).toBe("es")
    expect(resolveLanguage({ language: "auto" }, { LANGUAGE: "pt_BR:en" })).toBe("pt")
  })
})

describe("engine preference", () => {
  it("maps auto and system to the local engine", () => {
    expect(resolveEngineEngine("auto")).toBe("system")
    expect(resolveEngineEngine("system")).toBe("system")
    expect(resolveEngineEngine("piper")).toBe("piper")
    expect(resolveEngineEngine("edge")).toBe("edge")
  })

  it("prefers piper for auto when it is installed", () => {
    expect(resolveEngineEngine("auto", { piperAvailable: true })).toBe("piper")
    expect(resolveEngineEngine("auto", { piperAvailable: false })).toBe("system")
  })

  it("respects an explicit system choice even with piper installed", () => {
    expect(resolveEngineEngine("system", { piperAvailable: true })).toBe("system")
  })
})
