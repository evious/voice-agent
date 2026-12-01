import { mkdtemp, rm, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { DEFAULT_CONFIG } from "../src/core/config.js"
import { commandExists } from "../src/core/exec.js"
import { appPaths, ensureAppDirs, type AppPaths } from "../src/core/paths.js"
import { synthesizeText } from "../src/core/tts.js"
import { createPlatform } from "../src/platforms/linux.js"

const hasEspeak = process.platform === "linux" && (await commandExists("espeak-ng"))

const sandboxes: string[] = []

async function sandbox(): Promise<AppPaths> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-speech-"))
  sandboxes.push(dir)
  return await ensureAppDirs(appPaths({ VOICE_AGENT_HOME: dir }, process.platform))
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe.skipIf(!hasEspeak)("linux synthesis (espeak-ng)", () => {
  it("speaks Spanish by default and returns a real WAV", async () => {
    const paths = await sandbox()
    const adapter = createPlatform()

    const output = await synthesizeText(paths, adapter, {
      text: "Hola, esto es una prueba.",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
    })

    expect(output.voice.language).toBe("es")
    expect(output.result.engine).toBe("system")
    expect(output.result.durationMs).toBeGreaterThan(500)

    const info = await stat(output.result.file)
    expect(info.size).toBeGreaterThan(1_000)
  })

  it("honours an explicit voice and rate", async () => {
    const paths = await sandbox()
    const adapter = createPlatform()

    const slow = await synthesizeText(paths, adapter, {
      text: "Una frase para comparar velocidades.",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
      rate: 0.6,
    })
    const fast = await synthesizeText(paths, adapter, {
      text: "Una frase para comparar velocidades.",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
      rate: 1.5,
    })

    expect(slow.result.durationMs).toBeGreaterThan(fast.result.durationMs ?? 0)
  })

  it("refuses to speak Markdown that only contained code", async () => {
    const paths = await sandbox()
    const adapter = createPlatform()

    const failure = await synthesizeText(paths, adapter, {
      text: "```js\nconsole.log('hi')\n```",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
      skipCode: true,
    }).catch((error: unknown) => error)

    expect((failure as { code?: string }).code).toBe("EMPTY_TEXT")
  })

  it("rejects engines that do not exist yet", async () => {
    const paths = await sandbox()
    const adapter = createPlatform()

    const failure = await synthesizeText(paths, adapter, {
      text: "hola",
      config: { ...DEFAULT_CONFIG, language: "es" },
      noDownload: true,
      engine: "piper",
    }).catch((error: unknown) => error)

    expect((failure as { code?: string }).code).toBe("NO_ENGINE")
  })
})
