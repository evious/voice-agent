import { describe, expect, it } from "vitest"

import {
  VSIX_FILE,
  VSIX_URL,
  codeCliCandidates,
  mergeMcpConfig,
  userMcpCandidates,
  voiceAgentMcpServer,
} from "../src/core/vscode.js"

describe("extension release", () => {
  it("points at the vscode-v* release", () => {
    expect(VSIX_URL).toContain("/releases/download/vscode-v0.5.0/")
    expect(VSIX_URL.endsWith(VSIX_FILE)).toBe(true)
    expect(VSIX_FILE).toBe("local-voice-agent-0.5.0.vsix")
  })
})

describe("mergeMcpConfig", () => {
  const server = voiceAgentMcpServer()

  it("creates the servers object when the file is empty", () => {
    const { config, changed } = mergeMcpConfig({}, "voice-agent", server)

    expect(changed).toBe(true)
    expect(config.servers).toEqual({ "voice-agent": server })
  })

  it("is idempotent", () => {
    const first = mergeMcpConfig({}, "voice-agent", server)
    const second = mergeMcpConfig(first.config, "voice-agent", server)

    expect(second.changed).toBe(false)
    expect(second.config).toEqual(first.config)
  })

  it("keeps other servers untouched", () => {
    const existing = { servers: { other: { type: "stdio", command: "other", args: [] } } }
    const { config } = mergeMcpConfig(existing, "voice-agent", server)

    expect(config.servers).toHaveProperty("other")
    expect(config.servers).toHaveProperty("voice-agent")
  })

  it("replaces an outdated definition", () => {
    const existing = { servers: { "voice-agent": { type: "stdio", command: "node", args: ["old.js"] } } }
    const { config, changed } = mergeMcpConfig(existing, "voice-agent", server)

    expect(changed).toBe(true)
    expect(config.servers).toEqual({ "voice-agent": server })
  })

  it("ignores a malformed document", () => {
    const { config } = mergeMcpConfig(["nope"], "voice-agent", server)
    expect(config.servers).toEqual({ "voice-agent": server })
  })
})

describe("userMcpCandidates", () => {
  it("uses APPDATA on Windows", () => {
    const candidates = userMcpCandidates("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u")
    expect(candidates[0]).toBe("C:\\Users\\u\\AppData\\Roaming\\Code\\User\\mcp.json")
  })

  it("prefers the remote profile on Linux (WSL windows)", () => {
    const candidates = userMcpCandidates("linux", {}, "/home/u")
    expect(candidates[0]).toBe("/home/u/.vscode-server/data/User/mcp.json")
  })
})

describe("codeCliCandidates", () => {  it("finds the Windows install under LOCALAPPDATA", () => {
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
