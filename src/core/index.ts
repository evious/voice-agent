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
  spawnBackground,
  killPid,
  isPidAlive,
  commandExists,
  type ExecOptions,
  type ExecResult,
  type BackgroundHandle,
} from "./exec.js"
