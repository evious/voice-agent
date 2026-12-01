import { describe, expect, it } from "vitest"

import { chunkForSpeech, cleanForSpeech, prepareForSpeech } from "../src/core/text.js"

describe("cleanForSpeech", () => {
  it("removes fenced code blocks when skipCode is on", () => {
    const text = "Antes.\n\n```ts\nconst secret = 1\n```\n\nDespués."
    expect(cleanForSpeech(text, true)).toBe("Antes. Después.")
  })

  it("keeps the code body but drops the fence when skipCode is off", () => {
    const text = "Mira:\n\n```ts\nconst a = 1\n```"
    expect(cleanForSpeech(text, false)).toBe("Mira. const a = 1")
  })

  it("turns links into their text and drops images", () => {
    const text = "Ver [la guía](https://example.com) y ![logo](x.png)"
    expect(cleanForSpeech(text, true)).toBe("Ver la guía y")
  })

  it("strips headings, quotes, bullets and emphasis", () => {
    const text = "# Título\n\n> cita\n\n- uno\n- **dos**\n\n*fin*"
    expect(cleanForSpeech(text, true)).toBe("Título cita uno dos. fin")
  })

  it("drops table rows", () => {
    const text = "Antes\n| a | b |\n| - | - |\nDespués"
    expect(cleanForSpeech(text, true)).toBe("Antes Después")
  })

  it("turns blank lines into sentence breaks", () => {
    expect(cleanForSpeech("Uno\n\nDos", true)).toBe("Uno. Dos")
  })

  it("collapses repeated punctuation and stray spaces", () => {
    expect(cleanForSpeech("Hola  ,  mundo !!!", true)).toBe("Hola, mundo!")
  })

  it("keeps Spanish accents and punctuation intact", () => {
    expect(cleanForSpeech("¿Qué tal, ñandú?", true)).toBe("¿Qué tal, ñandú?")
  })

  it("returns an empty string for whitespace", () => {
    expect(cleanForSpeech("   \n\n  ", true)).toBe("")
  })
})

describe("chunkForSpeech", () => {
  it("returns no chunks for empty input", () => {
    expect(chunkForSpeech("")).toEqual([])
    expect(chunkForSpeech("   ")).toEqual([])
  })

  it("keeps short text in one chunk", () => {
    expect(chunkForSpeech("Hola mundo.")).toEqual(["Hola mundo."])
  })

  it("splits on sentence boundaries when over the limit", () => {
    const chunks = chunkForSpeech("Primera frase. Segunda frase. Tercera frase.", 20)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(20)
  })

  it("splits long sentences at word boundaries", () => {
    const text = "palabra ".repeat(80).trim()
    const chunks = chunkForSpeech(text, 50)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(50)
      expect(chunk).not.toMatch(/^\s|\s$/)
    }
  })

  it("never loses words", () => {
    const text = "uno dos tres cuatro cinco seis siete ocho nueve diez"
    const joined = chunkForSpeech(text, 12).join(" ")
    expect(joined).toBe(text)
  })
})

describe("prepareForSpeech", () => {
  it("cleans and chunks in one step", () => {
    expect(prepareForSpeech("**Hola** `mundo`", { skipCode: true })).toEqual(["Hola mundo"])
  })

  it("returns nothing when only code was present and skipCode is on", () => {
    expect(prepareForSpeech("```\nsolo codigo\n```", { skipCode: true })).toEqual([])
  })
})
