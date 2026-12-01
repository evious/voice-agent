import { stat } from "node:fs/promises"
import path from "node:path"

import { wavDurationMs } from "./audio.js"
import { VoiceError } from "./errors.js"
import { exec, execOrThrow } from "./exec.js"
import { downloadVerified } from "./models.js"
import { ensureDir, type AppPaths } from "./paths.js"
import type { TranscribeResult } from "./transcribe.js"

/**
 * Nemotron 3.5 ASR Streaming 0.6B, via transcribe.cpp.
 *
 * transcribe.cpp ships libraries and Python wheels but no CLI, so the binary
 * is built by `.github/workflows/native.yml` and attached to a release of this
 * repository. The model comes from Hugging Face; both are pinned and hashed.
 */
const RELEASE_TAG = "native-transcribe-v0.5.2"
const RELEASE_BASE = `https://github.com/evious/voice-agent/releases/download/${RELEASE_TAG}`

export const NEMOTRON_MODEL = {
  id: "nemotron-3.5-asr-streaming-0.6b-q8_0",
  file: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
  url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/main/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
  bytes: 751_094_240,
  sha256: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
} as const

export interface NemotronBinarySpec {
  name: string
  url: string
  bytes: number
  sha256: string
  archive: "tar.gz" | "zip"
  executable: string
}

export function nemotronBinarySpec(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): NemotronBinarySpec {
  if (platform === "win32") {
    return {
      name: "windows-x64",
      url: `${RELEASE_BASE}/transcribe-cli-windows-x64.zip`,
      bytes: 1_727_516,
      sha256: "4e462c3a566806efd080c8de88c099f58c55097880f298e87aa4cc62405cd796",
      archive: "zip",
      executable: "transcribe-cli.exe",
    }
  }

  if (platform === "linux" && arch === "arm64") {
    return {
      name: "linux-arm64",
      url: `${RELEASE_BASE}/transcribe-cli-linux-arm64.tar.gz`,
      bytes: 1_881_537,
      sha256: "0fc28a02d45d25cc3c11f089b11a7008f9e53c65c423e3e26262695586d2088f",
      archive: "tar.gz",
      executable: "transcribe-cli",
    }
  }

  if (platform === "linux") {
    return {
      name: "linux-x64",
      url: `${RELEASE_BASE}/transcribe-cli-linux-x64.tar.gz`,
      bytes: 2_117_984,
      sha256: "8f1573f4d10664efddef5c82cadd51022122c7b6b66e9d76aff36db978b5135c",
      archive: "tar.gz",
      executable: "transcribe-cli",
    }
  }

  throw new VoiceError({
    code: "UNSUPPORTED",
    message: `No Nemotron build for ${platform}/${arch}.`,
    nextStep: "Use the whisper engine (`--asr whisper`) on this platform.",
  })
}

/** BCP-47 tags the model expects; `auto` is not accepted by the CLI. */
const LANGUAGE_TAGS: Record<string, string> = {
  ar: "ar-SA",
  bg: "bg-BG",
  cs: "cs-CZ",
  da: "da-DK",
  de: "de-DE",
  en: "en-US",
  es: "es-ES",
  et: "et-EE",
  fi: "fi-FI",
  fr: "fr-FR",
  hi: "hi-IN",
  hr: "hr-HR",
  hu: "hu-HU",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  nb: "nb-NO",
  nl: "nl-NL",
  pl: "pl-PL",
  pt: "pt-BR",
  ro: "ro-RO",
  ru: "ru-RU",
  sk: "sk-SK",
  sv: "sv-SE",
  tr: "tr-TR",
  uk: "uk-UA",
  vi: "vi-VN",
  zh: "zh-CN",
}

/** Map our base language to the tag Nemotron needs, or undefined. */
export function nemotronLanguage(language: string): string | undefined {
  const base = (language.split(/[._-]/)[0] ?? "").toLowerCase()
  return LANGUAGE_TAGS[base]
}

export function nemotronBinaryDir(paths: AppPaths): string {
  return path.join(paths.cacheDir, "transcribe", nemotronBinarySpec().name)
}

export function nemotronBinaryPath(paths: AppPaths): string {
  return path.join(nemotronBinaryDir(paths), nemotronBinarySpec().executable)
}

export function nemotronModelPath(paths: AppPaths): string {
  return path.join(paths.modelsDir, "nemotron", NEMOTRON_MODEL.file)
}

export async function isNemotronInstalled(paths: AppPaths): Promise<boolean> {
  return (await fileSize(nemotronBinaryPath(paths))) > 0
}

export async function isNemotronModelInstalled(paths: AppPaths): Promise<boolean> {
  return (await fileSize(nemotronModelPath(paths))) === NEMOTRON_MODEL.bytes
}

export async function isNemotronReady(paths: AppPaths): Promise<boolean> {
  return (await isNemotronInstalled(paths)) && (await isNemotronModelInstalled(paths))
}

export interface NemotronInstallOptions {
  onProgress?: (message: string) => void
  signal?: AbortSignal
}

export async function ensureNemotronBinary(
  paths: AppPaths,
  options: NemotronInstallOptions = {},
): Promise<string> {
  const target = nemotronBinaryPath(paths)
  if ((await fileSize(target)) > 0) return target

  const spec = nemotronBinarySpec()
  const archive = path.join(paths.cacheDir, "downloads", path.basename(spec.url))

  await downloadVerified({
    url: spec.url,
    destination: archive,
    bytes: spec.bytes,
    sha256: spec.sha256,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onProgress === undefined
      ? {}
      : {
          onProgress: (received, total) =>
            options.onProgress?.(`transcribe.cpp ${formatBytes(received)} / ${formatBytes(total)}`),
        }),
  })

  const dir = nemotronBinaryDir(paths)
  await ensureDir(dir)

  if (spec.archive === "tar.gz") {
    await execOrThrow("tar", ["-xzf", archive, "-C", dir], { timeoutMs: 120_000 })
    await execOrThrow("chmod", ["755", target], { timeoutMs: 10_000 })
  } else {
    const { runPowerShell } = await import("../platforms/windows.js")
    await runPowerShell(
      paths,
      "param($Archive, $Destination)\nExpand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force\n",
      [archive, dir],
    )
  }

  return target
}

export async function ensureNemotronModel(
  paths: AppPaths,
  options: NemotronInstallOptions = {},
): Promise<string> {
  const target = nemotronModelPath(paths)
  if ((await fileSize(target)) === NEMOTRON_MODEL.bytes) return target

  await ensureDir(path.dirname(target))
  await downloadVerified({
    url: NEMOTRON_MODEL.url,
    destination: target,
    bytes: NEMOTRON_MODEL.bytes,
    sha256: NEMOTRON_MODEL.sha256,
    ...(options.onProgress === undefined
      ? {}
      : {
          onProgress: (received, total) =>
            options.onProgress?.(`nemotron ${formatBytes(received)} / ${formatBytes(total)}`),
        }),
  })
  return target
}

/** `text: (empty)` is how the CLI reports "no speech". */
export function parseNemotronOutput(stdout: string): string {
  const texts = stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("text:"))
    .map((line) => line.slice("text:".length).trim())

  const last = texts.at(-1) ?? ""
  return last === "(empty)" ? "" : last
}

export interface NemotronTranscribeOptions {
  audio: string
  model: string
  binary: string
  language: string
  timeoutMs?: number
}

export async function transcribeWithNemotron(
  options: NemotronTranscribeOptions,
): Promise<TranscribeResult> {
  const tag = nemotronLanguage(options.language)
  if (!tag) {
    throw new VoiceError({
      code: "UNSUPPORTED",
      message: `Nemotron does not support "${options.language}".`,
      nextStep: "Use `--asr whisper` for this language, or set an explicit supported language.",
    })
  }

  const startedAt = Date.now()
  const result = await exec(
    options.binary,
    [
      "-m",
      options.model,
      "-l",
      tag,
      "--backend",
      "cpu",
      "--timestamps",
      "none",
      "-q",
      options.audio,
    ],
    { timeoutMs: options.timeoutMs ?? 300_000, maxOutputBytes: 4 * 1024 * 1024 },
  )

  if (result.timedOut) {
    throw new VoiceError({
      code: "TIMEOUT",
      message: "Nemotron transcription took too long and was cancelled.",
      nextStep: "Try a shorter recording, or use `--asr whisper`.",
    })
  }

  if (result.code !== 0) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: `transcribe-cli failed (exit ${String(result.code)}).`,
      nextStep: "Run `voice-agent doctor` to check the Nemotron binary and model.",
      details: { stderr: result.stderr.slice(-2000) },
    })
  }

  return {
    text: parseNemotronOutput(result.stdout),
    language: tag,
    durationMs: Date.now() - startedAt,
    audioDurationMs: await wavDurationMs(options.audio),
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}
