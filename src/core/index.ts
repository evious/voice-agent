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

export {
  buildDoctorReport,
  type DoctorReport,
  type DictationStatus,
} from "./doctor.js"

export {
  speakText,
  type SpeakOptions,
  type SpeakOutcome,
} from "./speech.js"

export {
  dictate,
  type DictateOptions,
  type DictateResult,
} from "./dictate.js"

export {
  DEFAULT_MODEL_ID,
  MODELS,
  binaryPath,
  binarySpec,
  ensureBinary,
  ensureModel,
  modelById,
  modelPath,
  modelStatuses,
  type ModelSpec,
  type ModelStatus,
} from "./models.js"

export {
  SilenceTracker,
  detectCaptureSource,
  parseDshowAudioDevices,
  startRecording,
  type CaptureSource,
  type RecordOptions,
  type RecordResult,
  type Recorder,
} from "./record.js"

export {
  cleanTranscription,
  detectLanguage,
  transcribeAudio,
  type TranscribeOptions,
  type TranscribeResult,
} from "./transcribe.js"

export {
  copyToClipboard,
  clipboardTool,
  type ClipboardResult,
} from "./clipboard.js"

export {
  latestCopilotAnswer,
  parseTranscript,
} from "./transcript.js"

export {
  codexHome,
  ensureCodexMcpConfig,
  latestCodexAnswer,
  parseCodexRollout,
  type CodexAnswer,
  type CodexMcpResult,
} from "./codex.js"

export {
  NEMOTRON_MODEL,
  ensureNemotronBinary,
  ensureNemotronModel,
  isNemotronInstalled,
  isNemotronModelInstalled,
  isNemotronReady,
  nemotronBinaryPath,
  nemotronBinarySpec,
  nemotronLanguage,
  nemotronModelPath,
  parseNemotronOutput,
  transcribeWithNemotron,
  type NemotronBinarySpec,
  type NemotronTranscribeOptions,
} from "./nemotron.js"
