import { describe, expect, it } from "vitest"

import { VoiceError } from "../src/core/errors.js"
import type { Voice } from "../src/core/types.js"
import { defaultVoice, filterVoices, localeFromEnv, matchesLanguage, normalizeLocale, resolveVoice } from "../src/core/voices.js"

const voice = (id: string, language: string, name = id): Voice => ({
  id,
  name,
  language,
  engine: "system",
})

const voices: Voice[] = [
  voice("en", "en", "English"),
  voice("es", "es", "Spanish (Spain)"),
  voice("es-419", "es-419", "Spanish (Latin America)"),
  voice("pt-br", "pt-BR", "Portuguese (Brazil)"),
]

describe("matchesLanguage", () => {
  it("matches the base language of any locale", () => {
    expect(matchesLanguage("es-419", "es")).toBe(true)
    expect(matchesLanguage("es", "es-ES")).toBe(true)
    expect(matchesLanguage("en-US", "en")).toBe(true)
  })

  it("does not match different languages", () => {
    expect(matchesLanguage("es", "en")).toBe(false)
    expect(matchesLanguage("pt-BR", "es")).toBe(false)
  })
})

describe("filterVoices", () => {
  it("keeps only the requested language", () => {
    expect(filterVoices(voices, "es").map((v) => v.id)).toEqual(["es", "es-419"])
  })

  it("falls back to every voice when the language has none", () => {
    expect(filterVoices(voices, "de")).toHaveLength(voices.length)
  })
})

describe("defaultVoice", () => {
  it("prefers an exact locale match", () => {
    expect(defaultVoice(voices, "es-419")?.id).toBe("es-419")
  })

  it("accepts the base language", () => {
    expect(defaultVoice(voices, "es")?.id).toBe("es")
  })

  it("returns undefined when nothing matches", () => {
    expect(defaultVoice(voices, "de")).toBeUndefined()
  })
})

describe("defaultVoice for languages with no neutral voice", () => {
  // espeak lists no plain `en`: only variants, in a surprising order.
  const enVoices: Voice[] = [
    voice("en-029", "en-029", "English (Caribbean)"),
    voice("en-gb", "en-gb", "English (Great Britain)"),
    voice("en-us", "en-us", "English (America)"),
  ]

  it("follows the user's region", () => {
    expect(defaultVoice(enVoices, "en", "en-gb")?.id).toBe("en-gb")
  })

  it("falls back to the canonical variant", () => {
    expect(defaultVoice(enVoices, "en")?.id).toBe("en-us")
  })

  it("ignores a locale with no matching voice", () => {
    expect(defaultVoice(enVoices, "en", "en-au")?.id).toBe("en-us")
  })
})

describe("normalizeLocale", () => {
  it("normalizes environment locales", () => {
    expect(normalizeLocale("en_US.UTF-8")).toBe("en-us")
    expect(normalizeLocale("es_ES@euro")).toBe("es-es")
    expect(normalizeLocale("pt-BR")).toBe("pt-br")
  })

  it("reads a locale hint from the environment", () => {
    expect(localeFromEnv({ LANG: "es_ES.UTF-8" })).toBe("es-es")
    expect(localeFromEnv({ LC_ALL: "en_GB.UTF-8", LANG: "es_ES.UTF-8" })).toBe("en-gb")
    expect(localeFromEnv({ LANG: "C" })).toBeUndefined()
    expect(localeFromEnv({})).toBeUndefined()
  })
})

describe("resolveVoice", () => {
  it("resolves by id, case-insensitively", () => {
    expect(resolveVoice(voices, "ES-419").id).toBe("es-419")
  })

  it("resolves by display name", () => {
    expect(resolveVoice(voices, "spanish (spain)").id).toBe("es")
  })

  it("resolves a unique prefix", () => {
    expect(resolveVoice(voices, "pt").id).toBe("pt-br")
  })

  it("reports ambiguity instead of guessing", () => {
    const failure = (() => {
      try {
        resolveVoice(voices, "spanish")
        return null
      } catch (error) {
        return error
      }
    })()

    expect(failure).toBeInstanceOf(VoiceError)
    expect((failure as VoiceError).code).toBe("NO_VOICES")
    expect((failure as VoiceError).message).toContain("ambiguous")
  })

  it("suggests alternatives when nothing matches", () => {
    const failure = (() => {
      try {
        resolveVoice(voices, "espanol")
        return null
      } catch (error) {
        return error
      }
    })()

    expect((failure as VoiceError).nextStep).toContain("voice-agent voices")
  })

  it("rejects an empty request", () => {
    expect(() => resolveVoice(voices, "  ")).toThrow(VoiceError)
  })
})
