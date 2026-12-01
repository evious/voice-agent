import { describe, expect, it } from "vitest"

import {
  commandExists,
  exec,
  execOrThrow,
  isPidAlive,
  killPid,
  spawnBackground,
} from "../src/core/exec.js"
import { VoiceError } from "../src/core/errors.js"

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe("exec", () => {
  it("captures stdout and a zero exit code", async () => {
    const result = await exec(process.execPath, ["-e", "process.stdout.write('hi')"])
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("hi")
    expect(result.timedOut).toBe(false)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it("captures stderr and non-zero exit codes without throwing", async () => {
    const result = await exec(process.execPath, [
      "-e",
      "process.stderr.write('bad'); process.exit(3)",
    ])
    expect(result.code).toBe(3)
    expect(result.stderr).toBe("bad")
  })

  it("passes argv through without shell interpolation", async () => {
    const result = await exec(process.execPath, [
      "-e",
      "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
      "ñandú",
      "with space",
      "$HOME",
      "a;b",
    ])
    expect(JSON.parse(result.stdout)).toEqual(["ñandú", "with space", "$HOME", "a;b"])
  })

  it("writes stdin and closes it", async () => {
    const result = await exec(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], {
      input: "hola mundo",
    })
    expect(result.stdout).toBe("hola mundo")
  })

  it("reports a spawn failure as SPAWN_FAILED", async () => {
    await expect(exec("voice-agent-does-not-exist-xyz")).rejects.toMatchObject({
      name: "VoiceError",
      code: "SPAWN_FAILED",
    })
  })

  it("kills the process tree on timeout", async () => {
    const result = await exec(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
      timeoutMs: 300,
    })
    expect(result.timedOut).toBe(true)
    expect(result.code).not.toBe(0)
    expect(result.durationMs).toBeLessThan(20_000)
  })

  it("rejects with ABORTED when the signal fires", async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 200)

    const failure = await exec(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
      timeoutMs: 30_000,
      signal: controller.signal,
    }).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(VoiceError)
    expect((failure as VoiceError).code).toBe("ABORTED")
  })

  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      exec(process.execPath, ["-e", "0"], { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "ABORTED" })
  })

  it("guards against runaway output", async () => {
    await expect(
      exec(process.execPath, ["-e", "process.stdout.write('x'.repeat(200_000))"], {
        maxOutputBytes: 1_000,
      }),
    ).rejects.toMatchObject({ code: "IO" })
  })
})

describe("execOrThrow", () => {
  it("returns the result on success", async () => {
    const result = await execOrThrow(process.execPath, ["-e", "process.stdout.write('ok')"])
    expect(result.stdout).toBe("ok")
  })

  it("throws IO with the exit code on failure", async () => {
    const failure = await execOrThrow(process.execPath, [
      "-e",
      "process.stderr.write('nope'); process.exit(4)",
    ]).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(VoiceError)
    expect((failure as VoiceError).code).toBe("IO")
    expect((failure as VoiceError).message).toContain("4")
    expect((failure as VoiceError).details?.stderr).toBe("nope")
  })

  it("throws TIMEOUT when the command does not finish", async () => {
    const failure = await execOrThrow(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
      timeoutMs: 300,
    }).catch((error: unknown) => error)

    expect((failure as VoiceError).code).toBe("TIMEOUT")
  })
})

describe("commandExists", () => {
  it("finds node", async () => {
    expect(await commandExists("node")).toBe(true)
  })

  it("returns false for unknown commands", async () => {
    expect(await commandExists("voice-agent-does-not-exist-xyz")).toBe(false)
  })
})

describe("background processes", () => {
  it("starts detached and can be stopped by pid", async () => {
    const handle = spawnBackground(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"])
    expect(handle.pid).toBeGreaterThan(0)
    expect(await isPidAlive(handle.pid)).toBe(true)

    await handle.stop()

    let alive = true
    for (let attempt = 0; attempt < 50 && alive; attempt += 1) {
      await sleep(100)
      alive = await isPidAlive(handle.pid)
    }
    expect(alive).toBe(false)
  })

  it("reports unknown pids instead of throwing", async () => {
    expect(await killPid(999_999_999)).toBe(false)
    expect(await isPidAlive(0)).toBe(false)
    expect(await killPid(-5)).toBe(false)
  })
})
