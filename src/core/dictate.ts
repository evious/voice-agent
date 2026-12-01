import { randomUUID } from "node:crypto"
import { rm, stat } from "node:fs/promises"
import path from "node:path"

import { copyToClipboard } from "./clipboard.js"
import { loadConfig } from "./config.js"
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
import { ensureAppDirs, type AppPaths } from "./paths.js"
import { cleanupTempFiles } from "./playback.js"
import { detectCaptureSource, startRecording } from "./record.js"
import { transcribeAudio } from "./transcribe.js"

export interface DictateOptions {
  language?: string
  maxSeconds?: number
  modelId?: string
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
  const noDownload = options.noDownload === true || process.env.VOICE_AGENT_NO_DOWNLOAD === "1"

  const progress = options.onProgress

  await ensureBinaryOrExplain(paths, noDownload, progress)
  await ensureModelOrExplain(paths, modelId, noDownload, progress)

  const binary = binaryPath(paths)
  const model = modelPath(paths, modelId)
  const language = options.language ?? config.language ?? "auto"
  const maxSeconds = options.maxSeconds ?? config.maxSeconds

  const source = await detectCaptureSource()
  const outFile = path.join(paths.tempDir, `dictation-${randomUUID()}.wav`)
  const recorder = startRecording({
    outFile,
    maxSeconds,
    backend: source.backend,
    device: source.device,
    silenceMs: config.silenceMs,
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

    const result = await transcribeAudio({ audio: outFile, model, binary, language })
    text = result.text
    detectedLanguage = result.language
    transcribeMs = result.durationMs
    audioDurationMs = result.audioDurationMs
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
    model: spec.id,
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
