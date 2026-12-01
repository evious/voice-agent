import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { wavDurationMs } from "../src/core/audio.js"

const sandboxes: string[] = []

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** Minimal but valid 16-bit PCM WAV. */
function makeWav(seconds: number, sampleRate = 16_000): Buffer {
  const channels = 1
  const bitsPerSample = 16
  const dataSize = Math.round(sampleRate * seconds) * channels * (bitsPerSample / 8)
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write("RIFF", 0, "ascii")
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write("WAVE", 8, "ascii")
  buffer.write("fmt ", 12, "ascii")
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28)
  buffer.writeUInt16LE(channels * (bitsPerSample / 8), 32)
  buffer.writeUInt16LE(bitsPerSample, 34)
  buffer.write("data", 36, "ascii")
  buffer.writeUInt32LE(dataSize, 40)

  return buffer
}

async function tempFile(contents: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-audio-"))
  sandboxes.push(dir)
  const file = path.join(dir, "sample.wav")
  await writeFile(file, contents)
  return file
}

describe("wavDurationMs", () => {
  it("reads the duration from the header", async () => {
    expect(await wavDurationMs(await tempFile(makeWav(2)))).toBe(2000)
  })

  it("handles fractional durations", async () => {
    const duration = await wavDurationMs(await tempFile(makeWav(0.5)))
    expect(duration).toBe(500)
  })

  it("returns null for a missing file", async () => {
    expect(await wavDurationMs("/definitely/not/here.wav")).toBeNull()
  })

  it("returns null for a non-WAV file", async () => {
    expect(await wavDurationMs(await tempFile(Buffer.from("just text, no audio")))).toBeNull()
  })

  it("returns null for a truncated header", async () => {
    expect(await wavDurationMs(await tempFile(makeWav(1).subarray(0, 20)))).toBeNull()
  })
})
