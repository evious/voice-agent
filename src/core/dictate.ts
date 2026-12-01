import { randomUUID } from "node:crypto"
import { rm, stat } from "node:fs/promises"
import path from "node:path"

import { copyToClipboard } from "./clipboard.js"
import { loadConfig, resolveLanguage } from "./config.js"
import { VoiceError } from "./errors.js"
import {
  DEFAULT_MODEL_ID,
  binaryPath,
  ensureBinary,
  ensureModel,
  isFileOfSize,
  modelById,
  modelPath,
} from "./models.js"
import {
  NEMOTRON_MODEL,
  ensureNemotronBinary,
  ensureNemotronModel,
  isNemotronInstalled,
  isNemotronModelInstalled,
  nemotronBinaryPath,
  nemotronModelPath,
  transcribeWithNemotron,
} from "./nemotron.js"
import { ensureAppDirs, type AppPaths } from "./paths.js"
import { cleanupTempFiles } from "./playback.js"
import { detectCaptureSource, startRecording } from "./record.js"
import { transcribeAudio } from "./transcribe.js"

export interface DictateOptions {
  language?: string
  maxSeconds?: number
  modelId?: string
  /** Speech-to-text engine; defaults to the config. */
  asr?: "whisper" | "nemotron"
  /** Override the config's endpointing; 0 = push-to-talk (the caller stops). */
  silenceMs?: number
  /** Copy the result to the clipboard. Defaults to the config (`insert: copy`). */
  copy?: boolean
  /** Never download anything; fail with a clear error instead. */
  noDownload?: boolean
  onProgress?: (message: string) => void
  onRecordingStart?: () => void
  onWarning?: (message: string) => void
  /** Resolves to stop the recording early (pressing Enter). */
  stopSignal?: Promise<void>
}

export interface DictateResult {
  text: string
  language: string
  model: string
  asr: "whisper" | "nemotron"
  recordingMs: number
  audioDurationMs: number | null
  transcribeMs: number
  copied: boolean
  copyMethod?: string
  /** True when the model heard nothing: not an error, just an empty answer. */
  empty: boolean
}

/**
 * Record → transcribe → (optionally) copy.
 *
 * Shared by the CLI and the MCP server so both behave identically. Returns
 * `empty: true` instead of throwing when no speech was recognised: the caller
 * decides whether that is a failure (CLI exit code) or a normal answer (agent).
 */
export async function dictate(options: DictateOptions, paths: AppPaths): Promise<DictateResult> {
  await ensureAppDirs(paths)
  const config = await loadConfig(paths)
  await cleanupTempFiles(paths, { maxAgeMs: 60_000 })

  const modelId = options.modelId ?? config.model ?? DEFAULT_MODEL_ID
  const spec = modelById(modelId)
  const asr = options.asr ?? config.asr
  const noDownload = options.noDownload === true || process.env.VOICE_AGENT_NO_DOWNLOAD === "1"

  const progress = options.onProgress

  // Only install the engine that will actually run: whisper and Nemotron have
  // separate binaries and models, and nobody wants both.
  let binary = ""
  let model = ""

  if (asr === "nemotron") {
    await ensureNemotronOrExplain(paths, noDownload, progress)
    await ensureNemotronModelOrExplain(paths, noDownload, progress)
  } else {
    await ensureBinaryOrExplain(paths, noDownload, progress)
    await ensureModelOrExplain(paths, modelId, noDownload, progress)
    binary = binaryPath(paths)
    model = modelPath(paths, modelId)
  }

  const language = options.language ?? config.language ?? "auto"
  const maxSeconds = options.maxSeconds ?? config.maxSeconds

  const source = await detectCaptureSource()
  const outFile = path.join(paths.tempDir, `dictation-${randomUUID()}.wav`)
  const recorder = startRecording({
    outFile,
    maxSeconds,
    backend: source.backend,
    device: source.device,
    silenceMs: options.silenceMs ?? config.silenceMs,
  })

  options.onRecordingStart?.()

  if (options.stopSignal) {
    void options.stopSignal.then(() => recorder.stop()).catch(() => {})
  }

  let recordingMs = 0
  let text = ""
  let detectedLanguage = language
  let transcribeMs = 0
  let audioDurationMs: number | null = null

  try {
    const recording = await recorder.done
    recordingMs = recording.durationMs

    if (asr === "nemotron") {
      const nemotronBinary = await ensureNemotronOrExplain(paths, noDownload, progress)
      const nemotronModel = await ensureNemotronModelOrExplain(paths, noDownload, progress)
      const result = await transcribeWithNemotron({
        audio: outFile,
        model: nemotronModel,
        binary: nemotronBinary,
        language: language === "auto" ? resolveLanguage(config, process.env) : language,
      })
      text = result.text
      detectedLanguage = result.language
      transcribeMs = result.durationMs
      audioDurationMs = result.audioDurationMs
    } else {
      const result = await transcribeAudio({ audio: outFile, model, binary, language })
      text = result.text
      detectedLanguage = result.language
      transcribeMs = result.durationMs
      audioDurationMs = result.audioDurationMs
    }
  } finally {
    // The audio never outlives the transcription.
    await rm(outFile, { force: true }).catch(() => {})
  }

  const empty = text.length === 0
  const wantCopy =
    !empty && (options.copy ?? (config.insert === "copy"))

  let copied = false
  let copyMethod: string | undefined

  if (wantCopy) {
    try {
      const result = await copyToClipboard(paths, text)
      copied = true
      copyMethod = result.method
    } catch (error) {
      // Dictation succeeded; a missing clipboard tool must not lose the text.
      options.onWarning?.(
        `could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return {
    text,
    language: detectedLanguage,
    model: asr === "nemotron" ? NEMOTRON_MODEL.id : spec.id,
    asr,
    recordingMs,
    audioDurationMs,
    transcribeMs,
    copied,
    ...(copyMethod === undefined ? {} : { copyMethod }),
    empty,
  }
}

async function ensureBinaryOrExplain(
  paths: AppPaths,
  noDownload: boolean,
  onProgress: ((message: string) => void) | undefined,
): Promise<void> {
  if (await nonEmptyFile(binaryPath(paths))) return

  if (noDownload) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "whisper.cpp is not installed and downloads are disabled.",
      nextStep: "Run `voice-agent models download` once.",
    })
  }

  await ensureBinary(paths, onProgress === undefined ? {} : { onProgress })
}

async function ensureModelOrExplain(
  paths: AppPaths,
  modelId: string,
  noDownload: boolean,
  onProgress: ((message: string) => void) | undefined,
): Promise<void> {
  const spec = modelById(modelId)
  if (await isFileOfSize(modelPath(paths, modelId), spec.bytes)) return

  if (noDownload) {
    throw new VoiceError({
      code: "NO_MODEL",
      message: `Model "${modelId}" is not installed and downloads are disabled.`,
      nextStep: `Run \`voice-agent models download ${modelId}\` once.`,
    })
  }

  await ensureModel(paths, modelId, onProgress === undefined ? {} : { onProgress })
}

async function nonEmptyFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0
  } catch {
    return false
  }
}

async function ensureNemotronOrExplain(
  paths: AppPaths,
  noDownload: boolean,
  onProgress: ((message: string) => void) | undefined,
): Promise<string> {
  const target = nemotronBinaryPath(paths)
  if (await isNemotronInstalled(paths)) return target

  if (noDownload) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "The Nemotron engine is not installed and downloads are disabled.",
      nextStep: "Run `voice-agent models download nemotron` or set `asr` back to whisper.",
    })
  }

  onProgress?.("Installing the Nemotron engine (about 2 MB, one time)")
  return await ensureNemotronBinary(paths, onProgress === undefined ? {} : { onProgress })
}

async function ensureNemotronModelOrExplain(
  paths: AppPaths,
  noDownload: boolean,
  onProgress: ((message: string) => void) | undefined,
): Promise<string> {
  const target = nemotronModelPath(paths)
  if (await isNemotronModelInstalled(paths)) return target

  if (noDownload) {
    throw new VoiceError({
      code: "NO_MODEL",
      message: "The Nemotron model is not installed and downloads are disabled.",
      nextStep: "Run `voice-agent models download nemotron` first.",
    })
  }

  onProgress?.("Downloading the Nemotron model (about 750 MB, one time)")
  return await ensureNemotronModel(paths, onProgress === undefined ? {} : { onProgress })
}
