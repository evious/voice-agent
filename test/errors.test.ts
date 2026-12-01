import { describe, expect, it } from "vitest"

import {
  VOICE_ERROR_CODES,
  VoiceError,
  formatVoiceError,
  isVoiceError,
  toVoiceError,
} from "../src/core/errors.js"

describe("VoiceError", () => {
  it("keeps code, message, nextStep and details", () => {
    const error = new VoiceError({
      code: "NO_MIC",
      message: "No microphone found.",
      nextStep: "Run `voice-agent doctor`.",
      details: { platform: "linux" },
    })

    expect(error.name).toBe("VoiceError")
    expect(error.code).toBe("NO_MIC")
    expect(error.message).toBe("No microphone found.")
    expect(error.nextStep).toBe("Run `voice-agent doctor`.")
    expect(error.details).toEqual({ platform: "linux" })
  })

  it("serializes without empty optional fields", () => {
    const error = new VoiceError({ code: "BUSY", message: "Already playing." })
    expect(error.toJSON()).toEqual({ name: "VoiceError", code: "BUSY", message: "Already playing." })
  })

  it("preserves the original cause", () => {
    const cause = new Error("root cause")
    const error = new VoiceError({ code: "IO", message: "wrapper", cause })
    expect(error.cause).toBe(cause)
  })

  it("exposes a stable, deduplicated code list", () => {
    expect(new Set(VOICE_ERROR_CODES).size).toBe(VOICE_ERROR_CODES.length)
  })
})

describe("toVoiceError", () => {
  it("returns VoiceError instances untouched", () => {
    const original = new VoiceError({ code: "TIMEOUT", message: "slow" })
    expect(toVoiceError(original)).toBe(original)
  })

  it("wraps plain errors keeping the message", () => {
    const wrapped = toVoiceError(new Error("boom"))
    expect(wrapped).toBeInstanceOf(VoiceError)
    expect(wrapped.code).toBe("IO")
    expect(wrapped.message).toBe("boom")
  })

  it("wraps non-error values", () => {
    const wrapped = toVoiceError("just a string")
    expect(wrapped.message).toBe("just a string")
    expect(wrapped.code).toBe("IO")
  })
})

describe("formatVoiceError", () => {
  it("prints the next step on its own line", () => {
    const text = formatVoiceError(
      new VoiceError({ code: "NO_MODEL", message: "Model missing.", nextStep: "Run `va models`." }),
    )
    expect(text).toBe("NO_MODEL: Model missing.\n  -> Run `va models`.")
  })

  it("omits the arrow when there is no next step", () => {
    expect(formatVoiceError(new VoiceError({ code: "BUSY", message: "stop" }))).toBe("BUSY: stop")
  })
})

describe("isVoiceError", () => {
  it("narrows only VoiceError instances", () => {
    expect(isVoiceError(new VoiceError({ code: "IO", message: "x" }))).toBe(true)
    expect(isVoiceError(new Error("x"))).toBe(false)
    expect(isVoiceError(null)).toBe(false)
  })
})
