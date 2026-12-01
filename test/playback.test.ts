import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { appPaths, ensureAppDirs, type AppPaths } from "../src/core/paths.js"
import {
  cleanupTempFiles,
  currentPlayback,
  playbackRecordFile,
  startPlayback,
  stopPlayback,
  waitForPlayback,
} from "../src/core/playback.js"

const sandboxes: string[] = []

async function sandbox(): Promise<AppPaths> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-playback-"))
  sandboxes.push(dir)
  const paths = appPaths({ VOICE_AGENT_HOME: dir }, process.platform)
  return await ensureAppDirs(paths)
}

/** A player that behaves like a long audio file, on every platform. */
function fakePlayer(): { command: string; args: string[] } {
  return { command: process.execPath, args: ["-e", "setTimeout(() => {}, 30_000)"] }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("playback lifecycle", () => {
  it("reports nothing when idle", async () => {
    const paths = await sandbox()
    expect(await currentPlayback(paths)).toBeNull()
    expect(await stopPlayback(paths)).toBe(false)
  })

  it("records the player pid and exposes it to another call", async () => {
    const paths = await sandbox()
    const file = path.join(paths.tempDir, "utterance.wav")
    await writeFile(file, "not really audio")

    const { record } = await startPlayback(paths, fakePlayer(), {
      file,
      engine: "system",
      voice: "es",
    })

    expect(record.pid).toBeGreaterThan(0)
    const current = await currentPlayback(paths)
    expect(current?.pid).toBe(record.pid)
    expect(current?.voice).toBe("es")
    expect(current?.file).toBe(file)

    expect(await stopPlayback(paths)).toBe(true)
    expect(await currentPlayback(paths)).toBeNull()
  })

  it("deletes the wav and the record when stopped", async () => {
    const paths = await sandbox()
    const file = path.join(paths.tempDir, "utterance.wav")
    await writeFile(file, "x")

    await startPlayback(paths, fakePlayer(), { file, engine: "system", voice: null })
    await stopPlayback(paths)

    const remaining = await readdir(paths.tempDir)
    expect(remaining).toEqual([])
    expect(await readdir(paths.runtimeDir)).not.toContain("playback.json")
  })

  it("is idempotent on a second stop", async () => {
    const paths = await sandbox()
    const file = path.join(paths.tempDir, "utterance.wav")
    await writeFile(file, "x")

    await startPlayback(paths, fakePlayer(), { file, engine: "system", voice: null })
    expect(await stopPlayback(paths)).toBe(true)
    expect(await stopPlayback(paths)).toBe(false)
  })

  it("replaces the previous utterance instead of stacking players", async () => {
    const paths = await sandbox()
    const first = path.join(paths.tempDir, "first.wav")
    const second = path.join(paths.tempDir, "second.wav")
    await writeFile(first, "x")
    await writeFile(second, "x")

    const a = await startPlayback(paths, fakePlayer(), { file: first, engine: "system", voice: null })
    const b = await startPlayback(paths, fakePlayer(), { file: second, engine: "system", voice: null })

    expect(b.record.pid).not.toBe(a.record.pid)
    expect((await currentPlayback(paths))?.pid).toBe(b.record.pid)
    await stopPlayback(paths)
  })

  it("cleans up a record left by a dead process", async () => {
    const paths = await sandbox()
    await writeFile(
      playbackRecordFile(paths),
      JSON.stringify({ pid: 999_999_999, startedAt: new Date().toISOString(), file: "/nope.wav", player: "x", engine: "system", voice: null }),
      "utf8",
    )

    expect(await currentPlayback(paths)).toBeNull()
    expect(await stopPlayback(paths)).toBe(false)
  })

  it("ignores a corrupted record", async () => {
    const paths = await sandbox()
    await writeFile(playbackRecordFile(paths), "{broken", "utf8")
    expect(await currentPlayback(paths)).toBeNull()
  })
})

describe("waitForPlayback", () => {
  it("resolves when the player exits on its own", async () => {
    const paths = await sandbox()
    const file = path.join(paths.tempDir, "short.wav")
    await writeFile(file, "x")

    const { record } = await startPlayback(
      paths,
      { command: process.execPath, args: ["-e", "setTimeout(() => {}, 150)"] },
      { file, engine: "system", voice: null },
    )

    expect(await waitForPlayback(paths, record, { timeoutMs: 10_000, pollMs: 25 })).toBe(true)
    expect(await currentPlayback(paths)).toBeNull()
  })

  it("gives up when the player outlives the timeout", async () => {
    const paths = await sandbox()
    const file = path.join(paths.tempDir, "long.wav")
    await writeFile(file, "x")

    const { record } = await startPlayback(paths, fakePlayer(), { file, engine: "system", voice: null })
    expect(await waitForPlayback(paths, record, { timeoutMs: 200, pollMs: 25 })).toBe(false)
    await stopPlayback(paths)
  })
})

describe("cleanupTempFiles", () => {
  it("removes only old wav files", async () => {
    const paths = await sandbox()
    const oldFile = path.join(paths.tempDir, "old.wav")
    const newFile = path.join(paths.tempDir, "new.wav")
    const other = path.join(paths.tempDir, "keep.txt")
    await Promise.all([writeFile(oldFile, "x"), writeFile(newFile, "x"), writeFile(other, "x")])

    const past = new Date(Date.now() - 60 * 60 * 1000)
    await utimes(oldFile, past, past)

    expect(await cleanupTempFiles(paths, { maxAgeMs: 15 * 60 * 1000 })).toBe(1)

    const remaining = await readdir(paths.tempDir)
    expect(remaining.sort()).toEqual(["keep.txt", "new.wav"])
    await sleep(0)
  })

  it("never removes the utterance that is still playing", async () => {
    const paths = await sandbox()
    const playing = path.join(paths.tempDir, "playing.wav")
    const stale = path.join(paths.tempDir, "stale.wav")
    await Promise.all([writeFile(playing, "x"), writeFile(stale, "x")])

    const past = new Date(Date.now() - 60 * 60 * 1000)
    await Promise.all([utimes(playing, past, past), utimes(stale, past, past)])

    expect(await cleanupTempFiles(paths, { maxAgeMs: 1_000, protect: playing })).toBe(1)
    expect((await readdir(paths.tempDir)).sort()).toEqual(["playing.wav"])
  })
})
