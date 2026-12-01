import { dictate } from "../core/dictate.js"
import { VoiceError } from "../core/errors.js"
import { appPaths } from "../core/paths.js"
import { hasFlag, numberFlag, stringFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runDictate(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const progress = progressReporter(io)

  // On a TTY, Enter stops the recording; otherwise silence detection does.
  const stopSignal = io.isTTY ? io.waitForEnter() : undefined

  try {
    const result = await dictate(
      {
        language: stringFlag(args, "--language", "-l"),
        maxSeconds: numberFlag(args, "--max-seconds"),
        modelId: stringFlag(args, "--model"),
        asr: asrFlag(args),
        copy: hasFlag(args, "--copy") ? true : hasFlag(args, "--no-copy") ? false : undefined,
        noDownload: hasFlag(args, "--no-download"),
        onProgress: progress.report,
        onRecordingStart: () => {
          if (io.isTTY) io.err("Recording... press Enter to stop, or wait for silence.\n")
        },
        onWarning: (warning) => io.err(`warning: ${warning}\n`),
        ...(stopSignal === undefined ? {} : { stopSignal }),
      },
      paths,
    )

    if (result.empty) {
      throw new VoiceError({
        code: "EMPTY_AUDIO",
        message: "No speech was recognised in the recording.",
        nextStep: "Speak closer to the microphone, or check the input level with `voice-agent doctor`.",
        details: { recordingMs: result.recordingMs },
      })
    }

    if (hasFlag(args, "--json")) {
      io.out(
        `${JSON.stringify(
          {
            text: result.text,
            language: result.language,
            model: result.model,
            asr: result.asr,
            audioDurationMs: result.audioDurationMs,
            transcribeMs: result.transcribeMs,
            copied: result.copied,
            ...(result.copyMethod === undefined ? {} : { copyMethod: result.copyMethod }),
          },
          null,
          2,
        )}\n`,
      )
    } else {
      io.out(`${result.text}\n`)
      if (result.copied) io.err("(copied to the clipboard)\n")
    }

    return 0
  } finally {
    progress.finish()
  }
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

function asrFlag(args: ParsedArgs): "whisper" | "nemotron" | undefined {
  const value = stringFlag(args, "--asr")
  if (value === undefined) return undefined
  if (value !== "whisper" && value !== "nemotron") {
    throw new VoiceError({
      code: "CONFIG",
      message: `Unknown ASR engine "${value}".`,
      nextStep: "Use `--asr whisper` or `--asr nemotron`.",
    })
  }
  return value
}
