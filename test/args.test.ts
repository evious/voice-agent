import { describe, expect, it } from "vitest"

import { hasFlag, numberFlag, parseArgs, stringFlag } from "../src/cli/args.js"

describe("parseArgs", () => {
  it("separates the command from positionals", () => {
    const args = parseArgs(["config", "set", "voice", "es"])
    expect(args.command).toBe("config")
    expect(args.positionals).toEqual(["set", "voice", "es"])
  })

  it("reads --key value pairs", () => {
    const args = parseArgs(["speak", "--text", "hola mundo"])
    expect(stringFlag(args, "--text")).toBe("hola mundo")
  })

  it("reads --key=value", () => {
    const args = parseArgs(["speak", "--voice=es-419"])
    expect(stringFlag(args, "--voice")).toBe("es-419")
  })

  it("treats a flag followed by another flag as boolean", () => {
    const args = parseArgs(["speak", "--json", "--wait"])
    expect(hasFlag(args, "--json")).toBe(true)
    expect(hasFlag(args, "--wait")).toBe(true)
  })

  it("supports short flags and aliases", () => {
    const args = parseArgs(["speak", "-t", "hola"])
    expect(stringFlag(args, "--text", "-t")).toBe("hola")
  })

  it("parses numbers", () => {
    const args = parseArgs(["speak", "--rate", "1.5"])
    expect(numberFlag(args, "--rate")).toBe(1.5)
    expect(numberFlag(args, "--missing")).toBeUndefined()
  })

  it("ignores non-numeric numbers instead of producing NaN", () => {
    const args = parseArgs(["speak", "--rate", "fast"])
    expect(numberFlag(args, "--rate")).toBeUndefined()
  })

  it("keeps a dash-prefixed value out of flags when it is a number", () => {
    const args = parseArgs(["speak", "--rate", "-1"])
    expect(numberFlag(args, "--rate")).toBe(-1)
  })
})
