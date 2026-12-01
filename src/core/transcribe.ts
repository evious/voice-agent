import path from "node:path"

import { wavDurationMs } from "./audio.js"
import { VoiceError } from "./errors.js"
import { exec } from "./exec.js"

export interface TranscribeOptions {
  audio: string
  /** Absolute path to the whisper.cpp model. */
  model: string
  /** Absolute path to whisper-cli. */
  binary: string
  /** `auto` or a base language such as `es`. */
  language: string
  threads?: number
  timeoutMs?: number
}

export interface TranscribeResult {
  text: string
  language: string
  durationMs: number
  audioDurationMs: number | null
}

/**
 * whisper.cpp prints non-speech markers for silence, music and noise.
 * They are not transcription and must never reach the user or the agent.
 */
const NON_SPEECH_LINE = /^[[(].*[\])]$|^\*.*\*$|^♪+$/

export function cleanTranscription(raw: string): string {
  const lines = raw.split(/\r?\n/).map((line) => line.trim())

  const kept = lines
    .filter((line) => line.length > 0)
    .filter((line) => !NON_SPEECH_LINE.test(line))
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)

  return kept
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

export async function transcribeAudio(options: TranscribeOptions): Promise<TranscribeResult> {
  const threads = options.threads ?? Math.max(2, Math.min(8, Math.floor((await cpuCount()) / 2)))
  const startedAt = Date.now()

  const args = [
    "-m",
    options.model,
    "-f",
    options.audio,
    "-l",
    options.language || "auto",
    "-t",
    String(threads),
    "-nt",
  ]

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (process.platform === "linux") {
    // The tarball links against the .so files next to the binary.
    const dir = path.dirname(options.binary)
    env.LD_LIBRARY_PATH = [dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
  }

  const result = await exec(options.binary, args, {
    env,
    timeoutMs: options.timeoutMs ?? 180_000,
    maxOutputBytes: 4 * 1024 * 1024,
  })

  if (result.timedOut) {
    throw new VoiceError({
      code: "TIMEOUT",
      message: "Transcription took too long and was cancelled.",
      nextStep: "Use a smaller model (`--model tiny-q5_1`) or a shorter recording.",
    })
  }

  if (result.code !== 0) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: `whisper.cpp failed (exit ${String(result.code)}).`,
      nextStep: "Run `voice-agent doctor` to check the binary and the model.",
      details: { stderr: result.stderr.slice(-2000) },
    })
  }

  return {
    text: cleanTranscription(result.stdout),
    language: detectLanguage(result.stderr) ?? options.language,
    durationMs: Date.now() - startedAt,
    audioDurationMs: await wavDurationMs(options.audio),
  }
}

/** whisper.cpp reports `auto-detected language: es (p = 0.9)` on stderr. */
export function detectLanguage(stderr: string): string | undefined {
  const match = /auto-detected language:\s*([a-z]{2,3})/i.exec(stderr)
  return match?.[1]?.toLowerCase()
}

async function cpuCount(): Promise<number> {
  const { cpus } = await import("node:os")
  return cpus().length
}
