import { describe, expect, it } from "vitest"

import {
  VSIX_FILE,
  VSIX_URL,
  codeCliCandidates,
} from "../src/core/vscode.js"

describe("extension release", () => {
  it("points at the vscode-v* release", () => {
    expect(VSIX_URL).toContain("/releases/download/vscode-v0.2.0/")
    expect(VSIX_URL.endsWith(VSIX_FILE)).toBe(true)
    expect(VSIX_FILE).toBe("voice-agent-0.2.0.vsix")
  })
})

describe("codeCliCandidates", () => {
  it("finds the Windows install under LOCALAPPDATA", () => {
    const candidates = codeCliCandidates("win32", {
      LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
    })

    expect(candidates[0]).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd")
    expect(candidates).toContain("C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd")
  })

  it("includes Insiders", () => {
    const candidates = codeCliCandidates("win32", { LOCALAPPDATA: "C:\\Local" })
    expect(candidates.some((candidate) => candidate.includes("Insiders"))).toBe(true)
  })

  it("uses the application bundle on macOS", () => {
    const candidates = codeCliCandidates("darwin", {})
    expect(candidates[0]).toContain("Visual Studio Code.app")
  })

  it("falls back to PATH locations on Linux", () => {
    expect(codeCliCandidates("linux", {})).toContain("/usr/bin/code")
  })
})
