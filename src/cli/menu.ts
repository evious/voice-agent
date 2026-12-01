import { ConfigSchema, ENGINE_IDS, loadConfig, saveConfig, type Config } from "../core/config.js"
import { modelById, modelStatuses, ensureModel, formatBytes } from "../core/models.js"
import { appPaths } from "../core/paths.js"
import {
  DEFAULT_PIPER_VOICE,
  PIPER_VOICES,
  ensurePiper,
  ensurePiperVoice,
  piperVoiceById,
} from "../core/piper.js"
import { clearFinishedPlayback, waitForExit } from "../core/playback.js"
import { speakText } from "../core/speech.js"
import { loadPlatformAdapter } from "../core/tts.js"
import type { ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

/**
 * A plain numbered menu on purpose: it works over SSH, in WSL, over a pipe and
 * inside any terminal, without a TUI dependency.
 */
export async function runMenu(_args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  let config = await loadConfig(paths)

  const save = async (patch: Partial<Config>): Promise<void> => {
    config = ConfigSchema.parse({ ...config, ...patch })
    await saveConfig(paths, config)
  }

  for (;;) {
    const engine = describeEngine(config)
    io.out("\n voice-agent\n")
    io.out(`  1  language      ${config.language}\n`)
    io.out(`  2  engine        ${config.engine}  (${engine})\n`)
    io.out(`  3  voice         ${config.voice ?? "(default)"}\n`)
    io.out(`  4  dictation     ${config.model}\n`)
    io.out(`  5  asr           ${config.asr}\n`)
    io.out(`  6  rate          ${config.rate}\n`)
    io.out(`  7  skipCode      ${config.skipCode ? "yes" : "no"}\n`)
    io.out(`  8  install voices/models\n`)
    io.out(`  9  test voice\n`)
    io.out(`  10 test dictation\n`)
    io.out(`  0  exit\n\n`)

    const choice = (await io.ask("option> ")).trim()
    io.out("")

    if (choice === "0" || choice === "q" || choice === "") return 0

    try {
      switch (choice) {
        case "1": {
          const value = (await io.ask(`language [auto, es, en, pt] (${config.language}): `)).trim()
          if (value) await save({ language: value })
          break
        }
        case "2": {
          const value = (await io.ask(`engine [${ENGINE_IDS.join(", ")}] (${config.engine}): `)).trim()
          if (value) await save({ engine: value as Config["engine"] })
          break
        }
        case "3":
          await chooseVoice(config, io, async (voice) => await save({ voice }))
          break
        case "4":
          await chooseModel(config, io, paths, async (model) => await save({ model }))
          break
        case "5": {
          const value = (await io.ask(`asr [whisper, nemotron] (${config.asr}): `)).trim()
          if (value === "whisper" || value === "nemotron") await save({ asr: value })
          break
        }
        case "6": {
          const value = Number((await io.ask(`rate 0.5-2 (${config.rate}): `)).trim())
          if (Number.isFinite(value) && value >= 0.5 && value <= 2) await save({ rate: value })
          break
        }
        case "7":
          await save({ skipCode: !config.skipCode })
          break
        case "8":
          await installSomething(io, paths)
          break
        case "9":
          await testVoice(io, paths)
          break
        case "10":
          await testDictation(io)
          break
        default:
          io.out("unknown option\n")
      }
    } catch (error) {
      io.err(`${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
}

function describeEngine(config: Config): string {
  if (config.engine !== "auto") return config.engine
  return "auto: piper if installed, otherwise system"
}

async function chooseVoice(
  config: Config,
  io: Io,
  save: (voice: string | null) => Promise<void>,
): Promise<void> {
  const paths = appPaths(io.env)
  const adapter = await loadPlatformAdapter(paths)

  const piperInstalled = adapter.piper !== undefined
  const speech = config.engine === "system" || !piperInstalled ? adapter.speech : adapter.piper
  if (!speech) {
    io.out("No engine available. Install piper first (option 7).\n")
    return
  }

  const voices = await speech.listVoices()
  io.out(`${speech.engine} voices:\n`)
  for (const voice of voices) {
    const marker = voice.id === config.voice ? "*" : " "
    io.out(`  ${marker} ${voice.id.padEnd(28)} ${voice.name}\n`)
  }

  const value = (await io.ask("voice id (empty keeps, '-' resets): ")).trim()
  if (!value) return
  await save(value === "-" ? null : value)
}

async function chooseModel(
  config: Config,
  io: Io,
  paths: ReturnType<typeof appPaths>,
  save: (model: string) => Promise<void>,
): Promise<void> {
  const statuses = await modelStatuses(paths)
  io.out("dictation models:\n")
  for (const status of statuses) {
    const marker = status.id === config.model ? "*" : " "
    io.out(
      `  ${marker} ${status.id.padEnd(12)} ${status.installed ? "installed" : "not downloaded"}  ${status.label}\n`,
    )
  }

  const value = (await io.ask("model id (empty keeps): ")).trim()
  if (!value) return
  modelById(value)
  await save(value)
}

async function installSomething(io: Io, paths: ReturnType<typeof appPaths>): Promise<void> {
  io.out("  1  dictation model\n  2  piper voice\n  0  back\n")
  const choice = (await io.ask("option> ")).trim()
  if (choice === "0" || choice === "") return

  if (choice === "1") {
    const statuses = await modelStatuses(paths)
    io.out(statuses.map((status) => `  ${status.id} (${formatBytes(status.bytes)})`).join("\n") + "\n")
    const id = (await io.ask("model id: ")).trim()
    if (!id) return
    await download(io, async (report) => {
      await ensureModel(paths, id, { onProgress: report })
    })
    return
  }

  if (choice === "2") {
    io.out(PIPER_VOICES.map((voice) => `  ${voice.id} (${formatBytes(voice.bytes)})`).join("\n") + "\n")
    const id = (await io.ask(`voice id (${DEFAULT_PIPER_VOICE}): `)).trim() || DEFAULT_PIPER_VOICE
    piperVoiceById(id)
    await download(io, async (report) => {
      await ensurePiper(paths, { onProgress: report })
      await ensurePiperVoice(paths, id, { onProgress: report })
    })
  }
}

async function download(io: Io, work: (report: (message: string) => void) => Promise<void>): Promise<void> {
  let active = false
  const report = (message: string): void => {
    active = true
    io.err(`\r  ${message}`)
  }

  try {
    await work(report)
    io.out("done\n")
  } finally {
    if (active) io.err("\n")
  }
}

async function testVoice(io: Io, paths: ReturnType<typeof appPaths>): Promise<void> {
  const outcome = await speakText(paths, { text: "Hola, esta es la voz configurada. ¿Se entiende bien?" })
  io.out(`speaking with ${outcome.voice.name} [${outcome.voice.id}] via ${outcome.playback.record.engine}\n`)
  const result = await waitForExit(outcome.playback, {
    timeoutMs: (outcome.durationMs ?? 60_000) + 30_000,
  })
  await clearFinishedPlayback(paths, outcome.playback.record)
  io.out(result === "timeout" ? "playback timed out\n" : `done (${result.code === 0 ? "ok" : "player failed"})\n`)
}

async function testDictation(io: Io): Promise<void> {
  const { dictate } = await import("../core/dictate.js")
  io.out("recording... speak, then press Enter or wait for silence\n")
  const result = await dictate({}, appPaths(io.env))
  io.out(result.empty ? "(nothing recognised)\n" : `${result.text}\n`)
}
