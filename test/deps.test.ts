import { describe, expect, it } from "vitest"

import { installPlanFor, type PackageManager } from "../src/core/deps.js"

const apt: PackageManager = {
  id: "apt",
  command: "apt-get",
  needsRoot: true,
  installArgs: (pkg) => ["install", "-y", pkg],
}

const winget: PackageManager = {
  id: "winget",
  command: "winget",
  needsRoot: false,
  installArgs: (pkg) => ["install", "--id", pkg],
}

describe("installPlanFor", () => {
  it("builds a root command for apt", () => {
    const plan = installPlanFor("espeak-ng", apt)
    expect(plan).toEqual({
      command: "apt-get",
      args: ["install", "-y", "espeak-ng"],
      needsRoot: true,
      label: "sudo apt-get install -y espeak-ng",
    })
  })

  it("does not ask for root on winget", () => {
    const plan = installPlanFor("ffmpeg", winget)
    expect(plan?.needsRoot).toBe(false)
    expect(plan?.label).toBe("winget install --id Gyan.FFmpeg")
  })

  it("returns nothing for tools that are downloaded, not installed", () => {
    expect(installPlanFor("whisper-cli", apt)).toBeUndefined()
  })

  it("returns nothing without a package manager", () => {
    expect(installPlanFor("espeak-ng", null)).toBeUndefined()
  })

  it("returns nothing when the manager has no package for the tool", () => {
    expect(installPlanFor("powershell", apt)).toBeUndefined()
  })
})
