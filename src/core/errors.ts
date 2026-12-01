/**
 * Every failure the CLI/MCP can report carries a stable code, a message and,
 * when possible, a concrete next step. The MCP layer turns this into an
 * actionable tool error instead of a generic stack trace.
 */
export const VOICE_ERROR_CODES = [
  "NO_MIC",
  "NO_MODEL",
  "NO_ENGINE",
  "NO_VOICES",
  "BUSY",
  "TIMEOUT",
  "ABORTED",
  "EMPTY_AUDIO",
  "EMPTY_TEXT",
  "UNSUPPORTED",
  "CONFIG",
  "SPAWN_FAILED",
  "IO",
] as const

export type VoiceErrorCode = (typeof VOICE_ERROR_CODES)[number]

export interface VoiceErrorInit {
  code: VoiceErrorCode
  message: string
  /** What the user or agent should do next. Shown after the message. */
  nextStep?: string
  /** Machine-readable context (paths, exit codes, stderr tails...). */
  details?: Record<string, unknown>
  cause?: unknown
}

export class VoiceError extends Error {
  readonly code: VoiceErrorCode
  readonly nextStep: string | undefined
  readonly details: Record<string, unknown> | undefined

  constructor(init: VoiceErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = "VoiceError"
    this.code = init.code
    this.nextStep = init.nextStep
    this.details = init.details
  }

  toJSON(): {
    name: "VoiceError"
    code: VoiceErrorCode
    message: string
    nextStep?: string
    details?: Record<string, unknown>
  } {
    return {
      name: "VoiceError",
      code: this.code,
      message: this.message,
      ...(this.nextStep === undefined ? {} : { nextStep: this.nextStep }),
      ...(this.details === undefined ? {} : { details: this.details }),
    }
  }
}

export function isVoiceError(error: unknown): error is VoiceError {
  return error instanceof VoiceError
}

/** Wrap anything thrown into a VoiceError, keeping the original message. */
export function toVoiceError(error: unknown, fallbackCode: VoiceErrorCode = "IO"): VoiceError {
  if (isVoiceError(error)) return error
  if (error instanceof Error) {
    return new VoiceError({ code: fallbackCode, message: error.message, cause: error })
  }
  return new VoiceError({ code: fallbackCode, message: String(error), cause: error })
}

/** One-line-per-field rendering for terminals. */
export function formatVoiceError(error: unknown): string {
  const voiceError = toVoiceError(error)
  const lines = [`${voiceError.code}: ${voiceError.message}`]
  if (voiceError.nextStep) lines.push(`  -> ${voiceError.nextStep}`)
  return lines.join("\n")
}
