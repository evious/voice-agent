import { mkdtemp, rm, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { appPaths, ensureAppDirs } from "../src/core/paths.js"

describe("appPaths on linux", () => {
  it("follows XDG directories when they are absolute", () => {
    const paths = appPaths(
      {
        XDG_CONFIG_HOME: "/custom/config",
        XDG_CACHE_HOME: "/custom/cache",
        XDG_RUNTIME_DIR: "/run/user/1000",
      },
      "linux",
      "/home/u",
      "/tmp",
    )

    expect(paths.configDir).toBe("/custom/config/voice-agent")
    expect(paths.configFile).toBe("/custom/config/voice-agent/config.json")
    expect(paths.cacheDir).toBe("/custom/cache/voice-agent")
    expect(paths.modelsDir).toBe("/custom/cache/voice-agent/models")
    expect(paths.runtimeDir).toBe("/run/user/1000/voice-agent")
  })

  it("falls back to home defaults when XDG is unset", () => {
    const paths = appPaths({}, "linux", "/home/u", "/tmp")

    expect(paths.configDir).toBe("/home/u/.config/voice-agent")
    expect(paths.cacheDir).toBe("/home/u/.cache/voice-agent")
    expect(paths.runtimeDir).toBe("/tmp/voice-agent")
  })

  it("ignores relative XDG values, as the spec requires", () => {
    const paths = appPaths({ XDG_CONFIG_HOME: "relative/dir" }, "linux", "/home/u", "/tmp")
    expect(paths.configDir).toBe("/home/u/.config/voice-agent")
  })
})

describe("appPaths on windows", () => {
  it("uses APPDATA and LOCALAPPDATA", () => {
    const paths = appPaths(
      {
        APPDATA: "C:\\Users\\Fran Carlos\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\Fran Carlos\\AppData\\Local",
      },
      "win32",
      "C:\\Users\\Fran Carlos",
      "C:\\Users\\FRANCA~1\\AppData\\Local\\Temp",
    )

    expect(paths.configDir).toBe("C:\\Users\\Fran Carlos\\AppData\\Roaming\\voice-agent")
    expect(paths.configFile).toBe(
      "C:\\Users\\Fran Carlos\\AppData\\Roaming\\voice-agent\\config.json",
    )
    expect(paths.cacheDir).toBe("C:\\Users\\Fran Carlos\\AppData\\Local\\voice-agent")
    expect(paths.runtimeDir).toBe("C:\\Users\\Fran Carlos\\AppData\\Local\\voice-agent\\run")
  })
})

describe("appPaths on macOS", () => {
  it("uses Application Support and Caches", () => {
    const paths = appPaths({}, "darwin", "/Users/me", "/var/folders/x")
    expect(paths.configDir).toBe("/Users/me/Library/Application Support/voice-agent")
    expect(paths.cacheDir).toBe("/Users/me/Library/Caches/voice-agent")
  })
})

describe("appPaths override", () => {
  it("puts everything under VOICE_AGENT_HOME", () => {
    const paths = appPaths({ VOICE_AGENT_HOME: "/tmp/sandbox" }, "linux", "/home/u", "/tmp")
    expect(paths.configDir).toBe("/tmp/sandbox")
    expect(paths.cacheDir).toBe("/tmp/sandbox/cache")
    expect(paths.modelsDir).toBe("/tmp/sandbox/cache/models")
    expect(paths.runtimeDir).toBe("/tmp/sandbox/run")
  })

  it("ignores an empty override", () => {
    const paths = appPaths({ VOICE_AGENT_HOME: "   " }, "linux", "/home/u", "/tmp")
    expect(paths.configDir).toBe("/home/u/.config/voice-agent")
  })
})

describe("ensureAppDirs", () => {
  it("creates every directory idempotently", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "voice-agent-paths-"))
    try {
      const paths = appPaths({ VOICE_AGENT_HOME: root }, process.platform)
      await ensureAppDirs(paths)
      await ensureAppDirs(paths)

      for (const dir of [paths.configDir, paths.cacheDir, paths.modelsDir, paths.runtimeDir, paths.tempDir]) {
        const info = await stat(dir)
        expect(info.isDirectory()).toBe(true)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
