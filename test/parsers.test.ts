import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { espeakSpeed, parseEspeakVoices } from "../src/platforms/linux.js"
import { parseSapiVoices, sapiRate } from "../src/platforms/windows.js"

const fixture = readFileSync(new URL("./fixtures/espeak-voices.txt", import.meta.url), "utf8")

describe("parseEspeakVoices", () => {
  const voices = parseEspeakVoices(fixture)

  it("ignores the header line", () => {
    expect(voices.length).toBeGreaterThan(50)
    expect(voices.some((voice) => voice.id === "language")).toBe(false)
  })

  it("skips mbrola entries, which need an external binary", () => {
    expect(voices.some((voice) => voice.meta?.file?.startsWith("mb/"))).toBe(false)
  })

  it("deduplicates by language id", () => {
    const ids = voices.map((voice) => voice.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("turns underscores into readable names", () => {
    const spanish = voices.find((voice) => voice.id === "es")
    expect(spanish?.name).toBe("Spanish (Spain)")
  })

  it("keeps regional variants", () => {
    expect(voices.some((voice) => voice.id === "es-419")).toBe(true)
  })

  it("always reports the system engine", () => {
    expect(voices.every((voice) => voice.engine === "system")).toBe(true)
  })
})

describe("espeakSpeed", () => {
  it("maps 1x to the espeak default", () => {
    expect(espeakSpeed(1)).toBe(175)
  })

  it("scales and clamps", () => {
    expect(espeakSpeed(1.5)).toBe(263)
    expect(espeakSpeed(0.5)).toBe(88)
    expect(espeakSpeed(10)).toBe(450)
    expect(espeakSpeed(0.01)).toBe(80)
  })
})

describe("parseSapiVoices", () => {
  it("reads a single-object response as a one-element list", () => {
    const raw = JSON.stringify({ id: "Microsoft Helena Desktop", name: "Microsoft Helena Desktop", language: "es-ES", gender: "Female" })
    const voices = parseSapiVoices(raw)
    expect(voices).toHaveLength(1)
    expect(voices[0]?.language).toBe("es-ES")
    expect(voices[0]?.meta?.gender).toBe("Female")
  })

  it("reads an array response", () => {
    const raw = JSON.stringify([
      { id: "A", name: "A", language: "es-ES" },
      { id: "B", name: "B", language: "en-US" },
    ])
    expect(parseSapiVoices(raw).map((voice) => voice.id)).toEqual(["A", "B"])
  })

  it("returns nothing for malformed output", () => {
    expect(parseSapiVoices("not json")).toEqual([])
    expect(parseSapiVoices("[]")).toEqual([])
    expect(parseSapiVoices(JSON.stringify([{ id: "A" }]))).toEqual([])
  })
})

describe("sapiRate", () => {
  it("maps 1x to SAPI's neutral rate", () => {
    expect(sapiRate(1)).toBe(0)
    expect(sapiRate(0.5)).toBe(-5)
    expect(sapiRate(1.5)).toBe(5)
  })

  it("clamps to -10..10", () => {
    expect(sapiRate(0.1)).toBe(-9)
    expect(sapiRate(5)).toBe(10)
  })
})
