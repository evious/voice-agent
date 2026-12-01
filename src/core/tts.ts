import { randomUUID } from "node:crypto"
import path from "node:path"

import type { Config } from "./config.js"
import { baseLanguage, resolveEngineEngine, resolveLanguage } from "./config.js"
import { VoiceError } from "./errors.js"
import { ensureDir, type AppPaths } from "./paths.js"
import {
  createPiperAdapter,
  ensurePiper,
  ensurePiperVoice,
  piperVoiceForLanguage,
} from "./piper.js"
import { prepareForSpeech } from "./text.js"
import type { EngineId, PlatformAdapter, SynthResult, Voice } from "./types.js"
import { defaultVoice, resolveVoice } from "./voices.js"

/** Load the adapter for the current OS. macOS is phase 2. */
export async function loadPlatformAdapter(paths: AppPaths): Promise<PlatformAdapter> {
  let adapter: PlatformAdapter

  if (process.platform === "linux") {
    const module = await import("../platforms/linux.js")
    adapter = module.createPlatform()
  } else if (process.platform === "win32") {
    const module = await import("../platforms/windows.js")
    adapter = module.createPlatform(paths)
  } else {
    throw new VoiceError({
      code: "UNSUPPORTED",
      message: `Platform "${process.platform}" is not supported yet.`,
      nextStep: "Windows and Linux are supported in v0.1; macOS is planned for phase 2.",
    })
  }

  // A piper adapter is only exposed when it can actually speak.
  const { createPiperAdapter, isPiperReady } = await import("./piper.js")
  if (await isPiperReady(paths)) adapter.piper = createPiperAdapter(paths)

  return adapter
}

export interface SynthesizeInput {
  text: string
  config: Config
  voiceId?: string
  engine?: EngineId
  rate?: number
  skipCode?: boolean
  /** Never download piper or a voice; fail/hint instead. */
  noDownload?: boolean
  /** Force a language instead of resolving it from config/locale. */
  language?: string
  onProgress?: (message: string) => void
}

export interface SynthesizeOutput {
  result: SynthResult
  voice: Voice
  language: string
  rate: number
  chunks: number
  /** Set when the requested engine was not usable and something else ran. */
  hint?: string
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1
  return Math.min(2, Math.max(0.5, rate))
}

/**
 * The OS locale, asked only when the config says "auto".
 *
 * Linux has LANG; Windows does not, so the adapter reports the UI culture.
 */
export async function speechLocale(adapter: PlatformAdapter): Promise<string | undefined> {
  return await adapter.locale?.()
}

export async function resolveSpeechLanguage(
  adapter: PlatformAdapter,
  config: Pick<Config, "language">,
): Promise<string> {
  if (config.language && config.language !== "auto") return baseLanguage(config.language)
  return resolveLanguage(config, process.env, await speechLocale(adapter))
}

/**
 * Clean the text, resolve the engine/voice and produce one WAV file.
 *
 * v0.1 synthesizes the whole text at once: stop responsiveness comes from
 * killing the player, not from streaming. Sentence-level chunks are already
 * available in core/text.ts for the streaming engines (Edge/piper).
 */
export async function synthesizeText(
  paths: AppPaths,
  adapter: PlatformAdapter,
  input: SynthesizeInput,
): Promise<SynthesizeOutput> {
  const preference = input.engine ?? input.config.engine

  if (preference === "edge") {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "The Edge TTS engine is not available in this version.",
      nextStep: "Use `--engine piper` (local neural) or `--engine system`.",
    })
  }

  const language = input.language ?? (await resolveSpeechLanguage(adapter, input.config))
  const downloadsAllowed =
    input.noDownload !== true && process.env.VOICE_AGENT_NO_DOWNLOAD !== "1"

  let engine = resolveEngineEngine(preference, { piperAvailable: adapter.piper !== undefined })
  let hint: string | undefined

  // First run: install piper + a voice for the user's language instead of
  // falling back to espeak/SAPI, which is the difference between "robotic" and
  // "useful". Explicit --engine system is respected.
  if (!adapter.piper && (preference === "auto" || preference === "piper")) {
    const candidate = piperVoiceForLanguage(language)

    if (!candidate) {
      hint = `No piper voice for "${language}" yet; using the system voice.`
    } else if (!downloadsAllowed) {
      hint = "piper is not installed and downloads are disabled; using the system voice."
    } else {
      try {
        input.onProgress?.(`Installing piper and ${candidate.id} (about 90 MB, one time)`)
        await ensurePiper(paths, progressOptions(input.onProgress))
        await ensurePiperVoice(paths, candidate.id, progressOptions(input.onProgress))
        adapter.piper = createPiperAdapter(paths)
        engine = "piper"
      } catch (error) {
        hint = `Could not install piper (${messageOf(error)}); using the system voice.`
        engine = "system"
      }
    }
  }

  const speech = engine === "piper" ? adapter.piper : adapter.speech

  if (!speech) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "piper is not installed yet.",
      nextStep:
        "Run `voice-agent voices install` to download the piper binary and a voice (~90 MB, one time).",
    })
  }

  const chunks = prepareForSpeech(input.text, {
    skipCode: input.skipCode ?? input.config.skipCode,
  })
  if (chunks.length === 0) {
    throw new VoiceError({
      code: "EMPTY_TEXT",
      message: "There is nothing left to read after cleaning the Markdown.",
      nextStep: "Pass different text, or retry with --no-skip-code.",
    })
  }

  const rate = clampRate(input.rate ?? input.config.rate)

  const voices = await speech.listVoices()
  const requested = input.voiceId ?? input.config.voice ?? undefined
  const voice = requested
    ? resolveVoice(voices, requested)
    : defaultVoice(voices, language, await speechLocale(adapter))

  if (!voice) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: `No installed voice speaks "${language}".`,
      nextStep: "Run `voice-agent voices` and pick one with --voice.",
    })
  }

  await ensureDir(paths.tempDir)
  const outFile = path.join(paths.tempDir, `${randomUUID()}.wav`)

  const result = await speech.synthesize({
    text: chunks.join(" "),
    voice,
    language,
    rate,
    outFile,
  })

  return { result, voice, language, rate, chunks: chunks.length, ...(hint === undefined ? {} : { hint }) }
}

function progressOptions(onProgress: ((message: string) => void) | undefined) {
  return onProgress === undefined ? {} : { onProgress }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
