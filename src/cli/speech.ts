import { readFile } from "node:fs/promises"

import { ENGINE_IDS, loadConfig, resolveEngineEngine } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import { appPaths } from "../core/paths.js"
import {
  DEFAULT_PIPER_VOICE,
  PIPER_VOICES,
  ensurePiper,
  ensurePiperVoice,
  installedPiperVoices,
  piperBinaryPath,
  piperVoiceById,
} from "../core/piper.js"
import {
  cleanupTempFiles,
  clearFinishedPlayback,
  currentPlayback,
  stopPlayback,
  waitForExit,
} from "../core/playback.js"
import { speakText } from "../core/speech.js"
import { loadPlatformAdapter, resolveSpeechLanguage, speechLocale } from "../core/tts.js"
import type { EngineId } from "../core/types.js"
import { defaultVoice, filterVoices } from "../core/voices.js"
import { hasFlag, numberFlag, stringFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runSpeak(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const active = await currentPlayback(paths)
  await cleanupTempFiles(paths, { maxAgeMs: 60_000, protect: active?.file })

  const text = await readText(args, io)
  const engine = engineFlag(args)
  const rate = numberFlag(args, "--rate")

  let downloading = false
  const outcome = await (async () => {
    try {
      return await speakText(paths, {
        text,
        ...(stringFlag(args, "--voice") === undefined ? {} : { voiceId: stringFlag(args, "--voice") }),
        ...(engine === undefined ? {} : { engine }),
        ...(rate === undefined ? {} : { rate }),
        ...(hasFlag(args, "--no-skip-code") ? { skipCode: false } : {}),
        ...(hasFlag(args, "--no-download") ? { noDownload: true } : {}),
        onProgress: (message) => {
          downloading = true
          io.err(`\r  ${message}`)
        },
      })
    } finally {
      if (downloading) io.err("\n")
    }
  })()

  if (outcome.hint) io.err(`hint: ${outcome.hint}\n`)

  const { playback, voice } = outcome
  const record = playback.record

  if (hasFlag(args, "--json")) {
    io.out(
      `${JSON.stringify(
        {
          playing: true,
          pid: record.pid,
          engine: record.engine,
          voice: { id: voice.id, name: voice.name, language: voice.language },
          language: outcome.language,
          rate: outcome.rate,
          durationMs: outcome.durationMs,
          chunks: outcome.chunks,
          file: record.file,
        },
        null,
        2,
      )}\n`,
    )
  } else {
    const seconds = outcome.durationMs === null
      ? "unknown length"
      : `${(outcome.durationMs / 1000).toFixed(1)} s`
    io.out(`Speaking (${seconds}) with ${voice.name} [${voice.id}] via ${record.engine}.\n`)
    io.out(`pid ${record.pid}. Use \`voice-agent stop\` to interrupt.\n`)
  }

  if (hasFlag(args, "--wait")) {
    const limit = (outcome.durationMs ?? 60_000) + 60_000
    const result = await waitForExit(playback, { timeoutMs: limit })

    if (result === "timeout") {
      io.err("playback did not finish in time.\n")
      return 1
    }

    await clearFinishedPlayback(paths, record)

    if (result.code !== 0) {
      const detail = result.signal ? `signal ${result.signal}` : `exit ${String(result.code)}`
      io.err(`playback failed (${detail}). Check the audio device or set VOICE_AGENT_PLAYER.\n`)
      return 1
    }

    if (!hasFlag(args, "--json")) io.out("Done.\n")
  }

  return 0
}

export async function runStop(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const record = await currentPlayback(paths)
  const stopped = await stopPlayback(paths)
  await cleanupTempFiles(paths, { maxAgeMs: 60_000 })

  if (hasFlag(args, "--json")) {
    io.out(`${JSON.stringify({ stopped, pid: record?.pid ?? null })}\n`)
  } else if (stopped) {
    io.out(`Stopped playback (pid ${record?.pid ?? "?"}).\n`)
  } else {
    io.out("Nothing is playing.\n")
  }

  return 0
}

export async function runVoices(args: ParsedArgs, io: Io): Promise<number> {
  if (args.positionals[0] === "install") return await installVoice(args, io)

  const paths = appPaths(io.env)
  const config = await loadConfig(paths)
  const adapter = await loadPlatformAdapter(paths)

  const preference = engineFlag(args) ?? config.engine
  const engine = resolveEngineEngine(preference, { piperAvailable: adapter.piper !== undefined })

  if (engine === "piper" && !adapter.piper) return await listPiperCatalog(paths, io)
  if (engine === "edge") {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "The Edge TTS engine is not available in this version.",
      nextStep: "Use piper (local neural) or the system voices.",
    })
  }

  const speech = engine === "piper" ? adapter.piper : adapter.speech
  if (!speech) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "No speech engine is available.",
      nextStep: "Run `voice-agent doctor`.",
    })
  }

  const voices = await speech.listVoices()

  const explicitLanguage = stringFlag(args, "--language", "-l")
  const language = explicitLanguage ?? (await resolveSpeechLanguage(adapter, config))
  const filtered = filterVoices(voices, language)
  const selected = defaultVoice(
    filtered,
    language,
    explicitLanguage ? undefined : await speechLocale(adapter),
  )

  if (hasFlag(args, "--json")) {
    io.out(
      `${JSON.stringify(
        {
          engine,
          language,
          default: selected?.id ?? null,
          voices: filtered.map((voice) => ({
            id: voice.id,
            name: voice.name,
            language: voice.language,
            engine: voice.engine,
          })),
        },
        null,
        2,
      )}\n`,
    )
    return 0
  }

  if (filtered.length === 0) {
    io.out(`No voices found for "${language}" in the ${engine} engine.\n`)
    return 1
  }

  io.out(`${filtered.length} ${engine} voice(s) for "${language}":\n\n`)
  for (const voice of filtered) {
    const marker = voice.id === selected?.id ? "*" : " "
    io.out(`${marker} ${voice.id.padEnd(28)} ${voice.name} (${voice.language})\n`)
  }
  io.out("\n* = default for this language. Pass one with --voice <id>.\n")
  return 0
}

/** When piper is not installed yet, show what could be installed. */
async function listPiperCatalog(paths: Awaited<ReturnType<typeof appPaths>>, io: Io): Promise<number> {
  const installed = new Set((await installedPiperVoices(paths)).map((voice) => voice.id))

  io.out("piper is not installed yet. Available voices:\n\n")
  for (const voice of PIPER_VOICES) {
    const marker = voice.id === DEFAULT_PIPER_VOICE ? "*" : " "
    const state = installed.has(voice.id) ? "installed" : "not downloaded"
    io.out(`${marker} ${voice.id.padEnd(24)} ${state.padEnd(15)} ${voice.name}\n`)
  }
  io.out("\n* = default. Install with: voice-agent voices install [id]\n")
  return 0
}

async function installVoice(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const id = args.positionals[1] ?? DEFAULT_PIPER_VOICE
  const voice = piperVoiceById(id)

  let active = false
  const onProgress = (message: string): void => {
    active = true
    io.err(`\r  ${message}`)
  }

  try {
    const binary = await ensurePiper(paths, { onProgress })
    const files = await ensurePiperVoice(paths, id, { onProgress })

    if (hasFlag(args, "--json")) {
      io.out(`${JSON.stringify({ voice: id, binary, model: files.model, sampleRate: files.sampleRate })}\n`)
    } else {
      io.out(`\npiper ready\n  voice   ${id} (${voice.name})\n  binary  ${binary}\n  model   ${files.model}\n`)
      io.out('\nEngine "auto" uses piper from now on. Try: voice-agent speak --text "Hola"\n')
    }
    return 0
  } finally {
    if (active) io.err("\n")
  }
}

export { piperBinaryPath }

async function readText(args: ParsedArgs, io: Io): Promise<string> {
  const inline = stringFlag(args, "--text", "-t")
  if (inline !== undefined) return inline

  const file = stringFlag(args, "--file", "-f")
  if (file !== undefined) {
    try {
      return await readFile(file, "utf8")
    } catch (error) {
      throw new VoiceError({
        code: "IO",
        message: `Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
        nextStep: "Check the path and the file permissions.",
      })
    }
  }

  if (hasFlag(args, "--stdin") || !io.isTTY) {
    const text = await io.readStdin()
    if (text.trim()) return text
  }

  throw new VoiceError({
    code: "EMPTY_TEXT",
    message: "No text to speak.",
    nextStep: "Pass --text \"...\", --file <path>, or pipe text via stdin.",
  })
}

function engineFlag(args: ParsedArgs): EngineId | undefined {
  const value = stringFlag(args, "--engine")
  if (value === undefined) return undefined

  if (!ENGINE_IDS.includes(value as (typeof ENGINE_IDS)[number])) {
    throw new VoiceError({
      code: "CONFIG",
      message: `Unknown engine "${value}".`,
      nextStep: `Use one of: ${ENGINE_IDS.join(", ")}.`,
    })
  }

  if (value === "auto" || value === "system") return "system"

  return value as EngineId
}
