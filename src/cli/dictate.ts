import { randomUUID } from "node:crypto"
import { rm, stat } from "node:fs/promises"
import path from "node:path"

import { copyToClipboard } from "../core/clipboard.js"
import { loadConfig, resolveLanguage } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import {
  DEFAULT_MODEL_ID,
  binaryPath,
  ensureBinary,
  ensureModel,
  isFileOfSize,
  modelById,
  modelPath,
} from "../core/models.js"
import { appPaths, ensureAppDirs, type AppPaths } from "../core/paths.js"
import { cleanupTempFiles } from "../core/playback.js"
import { detectCaptureSource, startRecording } from "../core/record.js"
import { transcribeAudio } from "../core/transcribe.js"
import { hasFlag, numberFlag, stringFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runDictate(args: ParsedArgs, io: Io): Promise<number> {
  const paths = await ensureAppDirs(appPaths(io.env))
  const config = await loadConfig(paths)
  await cleanupTempFiles(paths, { maxAgeMs: 60_000 })

  const modelId = stringFlag(args, "--model") ?? DEFAULT_MODEL_ID
  const spec = modelById(modelId)
  const noDownload = hasFlag(args, "--no-download")

  const progress = progressReporter(io)
  try {
    await ensureBinaryOrExplain(paths, noDownload, progress)
    await ensureModelOrExplain(paths, modelId, noDownload, progress)
  } finally {
    progress.finish()
  }

  const binary = binaryPath(paths)
  const model = modelPath(paths, modelId)

  const language = stringFlag(args, "--language", "-l") ?? config.language ?? "auto"
  const maxSeconds = numberFlag(args, "--max-seconds") ?? config.maxSeconds
  const source = await detectCaptureSource()

  const outFile = path.join(paths.tempDir, `dictation-${randomUUID()}.wav`)
  const recorder = startRecording({
    outFile,
    maxSeconds,
    backend: source.backend,
    device: source.device,
  })

  if (io.isTTY) {
    io.err(`Recording... press Enter to stop (max ${maxSeconds}s).\n`)
    await Promise.race([
      recorder.done.then(
        () => undefined,
        () => undefined,
      ),
      io.waitForEnter(),
    ])
    recorder.stop()
  }

  let text: string
  let audioMs: number | null = null
  let transcribeMs = 0
  let detectedLanguage = language

  try {
    const recording = await recorder.done
    const result = await transcribeAudio({ audio: outFile, model, binary, language })
    text = result.text
    audioMs = result.audioDurationMs
    transcribeMs = result.durationMs
    detectedLanguage = result.language

    if (!text) {
      throw new VoiceError({
        code: "EMPTY_AUDIO",
        message: "No speech was recognised in the recording.",
        nextStep: "Speak closer to the microphone, or check the input level with `voice-agent doctor`.",
        details: { audioMs: recording.durationMs },
      })
    }
  } finally {
    // The audio never outlives the transcription.
    await rm(outFile, { force: true }).catch(() => {})
  }

  const wantCopy = hasFlag(args, "--copy") || (!hasFlag(args, "--no-copy") && config.insert === "copy")
  let copied = false
  let copyMethod: string | undefined

  if (wantCopy) {
    try {
      const result = await copyToClipboard(paths, text)
      copied = true
      copyMethod = result.method
    } catch (error) {
      // Dictation succeeded; a missing clipboard tool must not lose the text.
      io.err(`warning: could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }

  if (hasFlag(args, "--json")) {
    io.out(
      `${JSON.stringify(
        {
          text,
          language: detectedLanguage,
          model: spec.id,
          audioDurationMs: audioMs,
          transcribeMs,
          copied,
          ...(copyMethod === undefined ? {} : { copyMethod }),
        },
        null,
        2,
      )}\n`,
    )
  } else {
    io.out(`${text}\n`)
    if (copied) io.err("(copied to the clipboard)\n")
  }

  return 0
}

function progressReporter(io: Io): { report: (message: string) => void; finish: () => void } {
  let active = false
  return {
    report: (message: string) => {
      active = true
      io.err(`\r  ${message}`)
    },
    finish: () => {
      if (active) io.err("\n")
    },
  }
}

async function ensureBinaryOrExplain(
  paths: AppPaths,
  noDownload: boolean,
  progress: { report: (message: string) => void },
): Promise<void> {
  const target = binaryPath(paths)
  if (await nonEmptyFile(target)) return

  if (noDownload) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "whisper.cpp is not installed and --no-download was given.",
      nextStep: "Run `voice-agent models download` once.",
    })
  }

  await ensureBinary(paths, { onProgress: progress.report })
}

async function ensureModelOrExplain(
  paths: AppPaths,
  modelId: string,
  noDownload: boolean,
  progress: { report: (message: string) => void },
): Promise<void> {
  const spec = modelById(modelId)
  const installed = await isFileOfSize(modelPath(paths, modelId), spec.bytes)

  if (installed) return

  if (noDownload) {
    throw new VoiceError({
      code: "NO_MODEL",
      message: `Model "${modelId}" is not installed and --no-download was given.`,
      nextStep: `Run \`voice-agent models download ${modelId}\` once.`,
    })
  }

  await ensureModel(paths, modelId, { onProgress: progress.report })
}

async function nonEmptyFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0
  } catch {
    return false
  }
}
