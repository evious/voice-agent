export {
  VOICE_ERROR_CODES,
  VoiceError,
  isVoiceError,
  toVoiceError,
  formatVoiceError,
  type VoiceErrorCode,
  type VoiceErrorInit,
} from "./errors.js"

export {
  appPaths,
  ensureDir,
  ensureAppDirs,
  type AppPaths,
} from "./paths.js"

export {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  exec,
  execOrThrow,
  execInteractive,
  spawnBackground,
  killPid,
  isPidAlive,
  commandExists,
  type ExecOptions,
  type ExecResult,
  type BackgroundHandle,
} from "./exec.js"

export {
  ConfigSchema,
  DEFAULT_CONFIG,
  ENGINE_IDS,
  loadConfig,
  saveConfig,
  resolveLanguage,
  resolveEngineEngine,
  baseLanguage,
  detectLocaleLanguage,
  type Config,
  type EnginePreference,
} from "./config.js"

export {
  cleanForSpeech,
  chunkForSpeech,
  prepareForSpeech,
  DEFAULT_MAX_CHUNK,
  type PrepareOptions,
} from "./text.js"

export {
  matchesLanguage,
  filterVoices,
  defaultVoice,
  resolveVoice,
  normalizeLocale,
  localeFromEnv,
} from "./voices.js"

export { wavDurationMs } from "./audio.js"

export {
  currentPlayback,
  startPlayback,
  stopPlayback,
  waitForPlayback,
  cleanupTempFiles,
  speechTempFile,
  playbackRecordFile,
  type PlaybackRecord,
  type CleanupOptions,
} from "./playback.js"

export {
  loadPlatformAdapter,
  synthesizeText,
  clampRate,
  type SynthesizeInput,
  type SynthesizeOutput,
} from "./tts.js"

export type {
  EngineId,
  PlatformAdapter,
  PlayerCommand,
  SpeechAdapter,
  SynthOptions,
  SynthResult,
  Voice,
} from "./types.js"
