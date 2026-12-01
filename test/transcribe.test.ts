import { describe, expect, it } from "vitest"

import { cleanTranscription, detectLanguage } from "../src/core/transcribe.js"

describe("cleanTranscription", () => {
  it("keeps normal text and trims it", () => {
    expect(cleanTranscription("  Hola, ¿qué tal?  \n")).toBe("Hola, ¿qué tal?")
  })

  it("joins whisper's segment lines", () => {
    expect(cleanTranscription("Hola.\nEsto es una prueba.\n")).toBe("Hola. Esto es una prueba.")
  })

  it("drops non-speech markers", () => {
    expect(cleanTranscription("[BLANK_AUDIO]\n")).toBe("")
    expect(cleanTranscription("[MUSIC]\n(música)\n*ruido*\n♪\n")).toBe("")
  })

  it("drops markers but keeps real speech around them", () => {
    expect(cleanTranscription("[BLANK_AUDIO]\nHola mundo.\n(música)")).toBe("Hola mundo.")
  })

  it("collapses whitespace and stray spaces before punctuation", () => {
    expect(cleanTranscription("Hola    mundo ,   adiós .")).toBe("Hola mundo, adiós.")
  })

  it("keeps Spanish accents and question marks intact", () => {
    expect(cleanTranscription("¿Qué tal, ñandú?")).toBe("¿Qué tal, ñandú?")
  })

  it("returns an empty string for empty input", () => {
    expect(cleanTranscription("   \n\n ")).toBe("")
  })
})

describe("detectLanguage", () => {
  it("reads whisper's auto-detection line", () => {
    expect(detectLanguage("whisper_full_with_state: auto-detected language: es (p = 0.906418)")).toBe("es")
  })

  it("normalizes case", () => {
    expect(detectLanguage("auto-detected language: PT (p = 0.5)")).toBe("pt")
  })

  it("returns undefined when detection did not run", () => {
    expect(detectLanguage("load_backend: loaded CPU backend")).toBeUndefined()
    expect(detectLanguage("")).toBeUndefined()
  })
})
