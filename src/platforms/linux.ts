import { wavDurationMs } from "../core/audio.js"
import { baseLanguage } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import { commandExists, exec } from "../core/exec.js"
import { localeFromEnv } from "../core/voices.js"
import type {
  PlatformAdapter,
  PlayerCommand,
  SpeechAdapter,
  SynthOptions,
  SynthResult,
  Voice,
} from "../core/types.js"

const ESPEAK = "espeak-ng"
const DEFAULT_WPM = 175
const PLAYER_OVERRIDE_ENV = "VOICE_AGENT_PLAYER"

/** 1.0 -> 175 wpm, clamped to a range espeak-ng accepts. */
export function espeakSpeed(rate: number): number {
  return Math.min(450, Math.max(80, Math.round(DEFAULT_WPM * rate)))
}

/**
 * Parse `espeak-ng --voices`.
 *
 * Columns: Pty, Language, Age/Gender, VoiceName, File, Other languages.
 * Voice names never contain spaces (espeak uses underscores), which makes a
 * plain whitespace split safe. Mbrola entries are skipped: they need an extra
 * binary that is not part of the package, so offering them would break.
 */
export function parseEspeakVoices(output: string): Voice[] {
  const voices: Voice[] = []
  const seen = new Set<string>()

  for (const line of output.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5) continue

    const language = parts[1]
    const voiceName = parts[3]
    const file = parts[4]
    if (!language || !voiceName || !file) continue
    if (file.startsWith("mb/")) continue

    const id = language.toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)

    voices.push({
      id,
      name: voiceName.replace(/_/g, " "),
      language: id,
      engine: "system",
      meta: { file },
    })
  }

  return voices
}

async function listVoices(): Promise<Voice[]> {
  if (!(await commandExists(ESPEAK))) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "espeak-ng is not installed.",
      nextStep: "Run `voice-agent doctor --fix` (or `sudo apt install espeak-ng`).",
    })
  }

  const result = await exec(ESPEAK, ["--voices"], { timeoutMs: 15_000, maxOutputBytes: 512 * 1024 })
  if (result.code !== 0) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: `espeak-ng --voices failed with code ${String(result.code)}.`,
      nextStep: "Run `voice-agent doctor`.",
      details: { stderr: result.stderr.slice(-2000) },
    })
  }

  const voices = parseEspeakVoices(result.stdout)
  if (voices.length === 0) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: "espeak-ng reported no usable voices.",
      nextStep: "Reinstall espeak-ng including its data package.",
    })
  }
  return voices
}

async function synthesize(options: SynthOptions): Promise<SynthResult> {
  const voiceId = options.voice?.id ?? (baseLanguage(options.language) || "en")
  const args = [
    "-v",
    voiceId,
    "-s",
    String(espeakSpeed(options.rate)),
    "-w",
    options.outFile,
    options.text,
  ]

  const result = await exec(ESPEAK, args, { timeoutMs: 120_000, maxOutputBytes: 512 * 1024 })
  if (result.code !== 0) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: `espeak-ng could not synthesize speech (exit ${String(result.code)}).`,
      nextStep: "Try another voice, or run `voice-agent doctor`.",
      details: { stderr: result.stderr.slice(-2000), voice: voiceId },
    })
  }

  return {
    file: options.outFile,
    engine: "system",
    voice: options.voice,
    durationMs: await wavDurationMs(options.outFile),
  }
}

const PLAYERS: readonly { name: string; args: (file: string) => string[] }[] = [
  { name: "ffplay", args: (file) => ["-nodisp", "-autoexit", "-loglevel", "quiet", file] },
  { name: "pw-play", args: (file) => [file] },
  { name: "paplay", args: (file) => [file] },
  { name: "aplay", args: (file) => ["-q", file] },
  { name: "mpv", args: (file) => ["--no-video", "--really-quiet", file] },
]

async function player(file: string): Promise<PlayerCommand> {
  const override = process.env[PLAYER_OVERRIDE_ENV]?.trim()
  if (override) return { command: override, args: [file] }

  for (const candidate of PLAYERS) {
    if (await commandExists(candidate.name)) {
      return { command: candidate.name, args: candidate.args(file) }
    }
  }

  throw new VoiceError({
    code: "NO_ENGINE",
    message: "No audio player found (tried ffplay, pw-play, paplay, aplay, mpv).",
    nextStep: "Install ffmpeg (`sudo apt install ffmpeg`) or set VOICE_AGENT_PLAYER.",
  })
}

export function createPlatform(): PlatformAdapter {
  const speech: SpeechAdapter = { engine: "system", listVoices, synthesize }
  return { name: "linux", speech, player, locale: async () => localeFromEnv() }
}
