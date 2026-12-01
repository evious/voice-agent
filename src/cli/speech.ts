import { readFile } from "node:fs/promises"

import { ENGINE_IDS, loadConfig } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import { appPaths } from "../core/paths.js"
import {
  cleanupTempFiles,
  clearFinishedPlayback,
  currentPlayback,
  startPlayback,
  stopPlayback,
  waitForExit,
} from "../core/playback.js"
import { loadPlatformAdapter, resolveSpeechLanguage, speechLocale, synthesizeText } from "../core/tts.js"
import type { EngineId } from "../core/types.js"
import { defaultVoice, filterVoices } from "../core/voices.js"
import { hasFlag, numberFlag, stringFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runSpeak(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const active = await currentPlayback(paths)
  await cleanupTempFiles(paths, { maxAgeMs: 60_000, protect: active?.file })

  const config = await loadConfig(paths)
  const text = await readText(args, io)
  const engine = engineFlag(args)
  const rate = numberFlag(args, "--rate")

  const adapter = await loadPlatformAdapter(paths)
  const output = await synthesizeText(paths, adapter, {
    text,
    config,
    voiceId: stringFlag(args, "--voice"),
    ...(engine === undefined ? {} : { engine }),
    ...(rate === undefined ? {} : { rate }),
    ...(hasFlag(args, "--no-skip-code") ? { skipCode: false } : {}),
  })

  const player = await adapter.player(output.result.file)
  const playback = await startPlayback(paths, player, {
    file: output.result.file,
    engine: output.result.engine,
    voice: output.voice.id,
  })
  const { record } = playback

  if (hasFlag(args, "--json")) {
    io.out(
      `${JSON.stringify(
        {
          playing: true,
          pid: record.pid,
          engine: output.result.engine,
          voice: { id: output.voice.id, name: output.voice.name, language: output.voice.language },
          language: output.language,
          rate: output.rate,
          durationMs: output.result.durationMs,
          chunks: output.chunks,
          file: record.file,
        },
        null,
        2,
      )}\n`,
    )
  } else {
    const seconds = output.result.durationMs === null
      ? "unknown length"
      : `${(output.result.durationMs / 1000).toFixed(1)} s`
    io.out(`Speaking (${seconds}) with ${output.voice.name} [${output.voice.id}] via ${output.result.engine}.\n`)
    io.out(`pid ${record.pid}. Use \`voice-agent stop\` to interrupt.\n`)
  }

  if (hasFlag(args, "--wait")) {
    const limit = (output.result.durationMs ?? 60_000) + 60_000
    const outcome = await waitForExit(playback, { timeoutMs: limit })

    if (outcome === "timeout") {
      io.err("playback did not finish in time.\n")
      return 1
    }

    await clearFinishedPlayback(paths, record)

    if (outcome.code !== 0) {
      const detail = outcome.signal ? `signal ${outcome.signal}` : `exit ${String(outcome.code)}`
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
  const paths = appPaths(io.env)
  const config = await loadConfig(paths)
  const adapter = await loadPlatformAdapter(paths)
  const voices = await adapter.speech.listVoices()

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
          language,
          engine: adapter.speech.engine,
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
    io.out(`No voices found for "${language}".\n`)
    return 1
  }

  io.out(`${filtered.length} voice(s) for "${language}":\n\n`)
  for (const voice of filtered) {
    const marker = voice.id === selected?.id ? "*" : " "
    io.out(`${marker} ${voice.id.padEnd(28)} ${voice.name} (${voice.language})\n`)
  }
  io.out("\n* = default for this language. Pass one with --voice <id>.\n")
  return 0
}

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
