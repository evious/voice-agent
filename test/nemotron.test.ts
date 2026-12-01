import { describe, expect, it } from "vitest"

import {
  nemotronBinarySpec,
  nemotronLanguage,
  parseNemotronOutput,
} from "../src/core/nemotron.js"

describe("nemotronLanguage", () => {
  it("maps base languages to the tags the model expects", () => {
    expect(nemotronLanguage("es")).toBe("es-ES")
    expect(nemotronLanguage("es-419")).toBe("es-ES")
    expect(nemotronLanguage("en_GB")).toBe("en-US")
    expect(nemotronLanguage("pt-BR")).toBe("pt-BR")
    expect(nemotronLanguage("ja")).toBe("ja-JP")
  })

  it("returns undefined for unsupported languages", () => {
    expect(nemotronLanguage("auto")).toBeUndefined()
    expect(nemotronLanguage("xx")).toBeUndefined()
  })
})

describe("parseNemotronOutput", () => {
  it("reads the transcript", () => {
    expect(parseNemotronOutput("run: ok\ntext: Hola, mundo.\n")).toBe("Hola, mundo.")
  })

  it("treats (empty) as no speech", () => {
    expect(parseNemotronOutput("run: ok\ntext: (empty)\n")).toBe("")
  })

  it("takes the last text line when the CLI prints several", () => {
    expect(parseNemotronOutput("text: first\ntext: last\n")).toBe("last")
  })

  it("returns nothing for unrelated output", () => {
    expect(parseNemotronOutput("run: ok\n")).toBe("")
    expect(parseNemotronOutput("")).toBe("")
  })
})

describe("nemotronBinarySpec", () => {
  it("resolves per platform", () => {
    expect(nemotronBinarySpec("linux", "x64").name).toBe("linux-x64")
    expect(nemotronBinarySpec("linux", "arm64").name).toBe("linux-arm64")
    expect(nemotronBinarySpec("win32", "x64").executable).toBe("transcribe-cli.exe")
  })

  it("uses a stable release asset URL", () => {
    expect(nemotronBinarySpec("linux", "x64").url).toContain("native-transcribe-v0.5.2")
    expect(nemotronBinarySpec("linux", "x64").url).toMatch(/transcribe-cli-linux-x64\.tar\.gz$/)
  })

  it("refuses unsupported platforms", () => {
    expect(() => nemotronBinarySpec("darwin", "arm64")).toThrow(/No Nemotron build/)
  })
})
