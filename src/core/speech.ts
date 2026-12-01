import type { Config } from "./config.js"
import { loadConfig } from "./config.js"
import type { AppPaths } from "./paths.js"
import { ensureDir } from "./paths.js"
import { startPlayback, type Playback } from "./playback.js"
import { loadPlatformAdapter, synthesizeText } from "./tts.js"
import type { EngineId, Voice } from "./types.js"

export interface SpeakOptions {
  text: string
  voiceId?: string
  engine?: EngineId
  rate?: number
  skipCode?: boolean
  noDownload?: boolean
  /** Force a language (the extension passes the editor's language). */
  language?: string
  onProgress?: (message: string) => void
}

export interface SpeakOutcome {
  playback: Playback
  voice: Voice
  language: string
  rate: number
  durationMs: number | null
  chunks: number
  /** Set when the requested engine could not be used. */
  hint?: string
}

/**
 * Clean, synthesize and start playback. Returns as soon as the player is
 * running: callers either report the pid (CLI/MCP) or await `playback.exit`.
 */
export async function speakText(paths: AppPaths, options: SpeakOptions): Promise<SpeakOutcome> {
  const config: Config = await loadConfig(paths)
  const adapter = await loadPlatformAdapter(paths)

  const output = await synthesizeText(paths, adapter, {
    text: options.text,
    config,
    ...(options.voiceId === undefined ? {} : { voiceId: options.voiceId }),
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.rate === undefined ? {} : { rate: options.rate }),
    ...(options.skipCode === undefined ? {} : { skipCode: options.skipCode }),
    ...(options.noDownload === undefined ? {} : { noDownload: options.noDownload }),
    ...(options.language === undefined ? {} : { language: options.language }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  })

  await ensureDir(paths.tempDir)
  const player = await adapter.player(output.result.file)
  const playback = await startPlayback(paths, player, {
    file: output.result.file,
    engine: output.result.engine,
    voice: output.voice.id,
  })

  return {
    playback,
    voice: output.voice,
    language: output.language,
    rate: output.rate,
    durationMs: output.result.durationMs,
    chunks: output.chunks,
    ...(output.hint === undefined ? {} : { hint: output.hint }),
  }
}
