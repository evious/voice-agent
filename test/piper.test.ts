import { describe, expect, it } from "vitest"

import {
  DEFAULT_PIPER_VOICE,
  PIPER_VOICES,
  lengthScale,
  piperBinarySpec,
  piperSampleRate,
  piperVoiceById,
  sanitizePiperConfig,
} from "../src/core/piper.js"

describe("piper catalog", () => {
  it("has a default that exists", () => {
    expect(piperVoiceById(DEFAULT_PIPER_VOICE).id).toBe(DEFAULT_PIPER_VOICE)
  })

  it("keeps ids unique and hashes well formed", () => {
    expect(new Set(PIPER_VOICES.map((voice) => voice.id)).size).toBe(PIPER_VOICES.length)
    for (const voice of PIPER_VOICES) {
      expect(voice.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(voice.jsonSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(voice.bytes).toBeGreaterThan(1_000_000)
    }
  })

  it("reports unknown voices with the available list", () => {
    const failure = (() => {
      try {
        piperVoiceById("nope")
        return null
      } catch (error) {
        return error as { code?: string; nextStep?: string }
      }
    })()

    expect(failure?.code).toBe("NO_VOICES")
    expect(failure?.nextStep).toContain("davefx")
  })
})

describe("piper binaries", () => {
  it("resolves per platform", () => {
    expect(piperBinarySpec("linux", "x64").executable).toBe("piper")
    expect(piperBinarySpec("linux", "arm64").name).toBe("linux-arm64")
    expect(piperBinarySpec("win32", "x64").executable).toBe("piper.exe")
  })

  it("refuses unsupported platforms", () => {
    expect(() => piperBinarySpec("darwin", "arm64")).toThrow(/No piper build/)
  })
})

describe("sanitizePiperConfig", () => {
  // The 2023 binary aborts on phoneme keys longer than one codepoint.
  const config = {
    audio: { sample_rate: 22_050 },
    phoneme_id_map: {
      a: [1],
      ñ: [2],
      aɪ: [3],
      oʊ: [4],
      " ": [5],
    },
  }

  it("removes multi-codepoint phonemes and keeps the rest", () => {
    const { config: cleaned, removed } = sanitizePiperConfig(config)

    expect(removed.sort()).toEqual(["aɪ", "oʊ"])
    expect(Object.keys(cleaned.phoneme_id_map as object).sort()).toEqual([" ", "a", "ñ"])
  })

  it("does not mutate the input", () => {
    sanitizePiperConfig(config)
    expect(Object.keys(config.phoneme_id_map)).toHaveLength(5)
  })

  it("keeps the audio metadata", () => {
    const { config: cleaned } = sanitizePiperConfig(config)
    expect(piperSampleRate(cleaned)).toBe(22_050)
  })

  it("rejects anything that is not an object", () => {
    expect(() => sanitizePiperConfig("nope")).toThrow(/not a JSON object/)
  })
})

describe("rate mapping", () => {
  it("keeps 1x at piper's default", () => {
    expect(lengthScale(1)).toBe(1)
  })

  it("inverts the rate: faster speech means a shorter length scale", () => {
    expect(lengthScale(1.5)).toBeCloseTo(0.667, 3)
    expect(lengthScale(0.5)).toBe(2)
  })

  it("clamps out-of-range values", () => {
    expect(lengthScale(0.1)).toBe(2)
    expect(lengthScale(9)).toBe(0.5)
    expect(lengthScale(Number.NaN)).toBe(1)
  })
})
