/** Shared contracts between the core, the platform adapters and the CLI/MCP. */

export type EngineId = "system" | "piper" | "edge"

export interface Voice {
  /** What the user passes to `--voice`. Unique per engine. */
  id: string
  /** Human label shown by `voice-agent voices`. */
  name: string
  /** Base or full locale: `es`, `es-ES`, `es-419`. */
  language: string
  engine: EngineId
  meta?: Record<string, string>
}

export interface SynthOptions {
  text: string
  /** Explicit voice; null means "pick one for `language`". */
  voice: Voice | null
  language: string
  /** 1 = normal speed. */
  rate: number
  /** Destination WAV file (16-bit PCM). */
  outFile: string
}

export interface SynthResult {
  file: string
  engine: EngineId
  voice: Voice | null
  durationMs: number | null
}

export interface SpeechAdapter {
  engine: EngineId
  listVoices(): Promise<Voice[]>
  synthesize(options: SynthOptions): Promise<SynthResult>
}

export interface PlayerCommand {
  command: string
  args: string[]
}

export interface PlatformAdapter {
  /** `linux`, `win32`... used in reports. */
  name: string
  speech: SpeechAdapter
  /** Resolve the best available player for a 16-bit PCM WAV file. */
  player(file: string): Promise<PlayerCommand>
  /** OS locale, needed when the platform does not set LANG (Windows). */
  locale?: () => Promise<string | undefined>
  /** Local neural engine, present only when its binary and a voice are installed. */
  piper?: SpeechAdapter
}
