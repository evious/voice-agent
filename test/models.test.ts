import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  DEFAULT_MODEL_ID,
  MODELS,
  binaryPath,
  binarySpec,
  downloadVerified,
  modelById,
  modelPath,
  modelStatuses,
} from "../src/core/models.js"
import { appPaths, ensureAppDirs } from "../src/core/paths.js"

const sandboxes: string[] = []

async function sandbox(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voice-agent-models-"))
  sandboxes.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("manifest", () => {
  it("has a valid default model", () => {
    expect(modelById(DEFAULT_MODEL_ID).file).toBe("ggml-base-q5_1.bin")
  })

  it("rejects unknown models with the available list", () => {
    const failure = (() => {
      try {
        modelById("nope")
        return null
      } catch (error) {
        return error as { code?: string; nextStep?: string }
      }
    })()

    expect(failure?.code).toBe("NO_MODEL")
    expect(failure?.nextStep).toContain("base-q5_1")
  })

  it("keeps every sha256 shaped like a sha256", () => {
    for (const model of MODELS) expect(model.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(new Set(MODELS.map((model) => model.id)).size).toBe(MODELS.length)
  })

  it("resolves the binary per platform", () => {
    expect(binarySpec("linux", "x64").binary).toBe("whisper-cli")
    expect(binarySpec("linux", "arm64").url).toContain("arm64")
    expect(binarySpec("win32", "x64").binary.endsWith("whisper-cli.exe")).toBe(true)
  })

  it("refuses platforms with no official build", () => {
    expect(() => binarySpec("darwin", "arm64")).toThrow(/No whisper.cpp build/)
  })

  it("puts models and the binary under the cache directory", async () => {
    const dir = await sandbox()
    const paths = await ensureAppDirs(appPaths({ VOICE_AGENT_HOME: dir }, process.platform))
    expect(modelPath(paths, DEFAULT_MODEL_ID)).toContain(paths.modelsDir)
    expect(binaryPath(paths)).toContain(paths.cacheDir)
  })
})

describe("modelStatuses", () => {
  it("reports what is installed", async () => {
    const dir = await sandbox()
    const paths = await ensureAppDirs(appPaths({ VOICE_AGENT_HOME: dir }, process.platform))

    const before = await modelStatuses(paths)
    expect(before.every((status) => !status.installed)).toBe(true)

    const spec = modelById(DEFAULT_MODEL_ID)
    await writeFile(modelPath(paths, spec.id), Buffer.alloc(spec.bytes))

    const after = await modelStatuses(paths)
    expect(after.find((status) => status.id === spec.id)?.installed).toBe(true)
  })
})

describe("downloadVerified", () => {
  const body = Buffer.from("voice-agent test payload ".repeat(512))
  const digest = createHash("sha256").update(body).digest("hex")

  interface ServerHandle {
    url: string
    close: () => Promise<void>
  }

  async function serve(options: { ignoreRange?: boolean; truncate?: boolean } = {}): Promise<ServerHandle> {
    const server = createServer((request, response) => {
      const range = request.headers.range
      const match = range ? /bytes=(\d+)-/.exec(range) : null

      if (match && !options.ignoreRange) {
        const start = Number(match[1])
        const slice = body.subarray(start)
        response.writeHead(206, {
          "Content-Range": `bytes ${start}-${body.length - 1}/${body.length}`,
          "Content-Length": slice.length,
        })
        response.end(slice)
        return
      }

      response.writeHead(200, { "Content-Length": body.length })
      if (options.truncate) {
        response.write(body.subarray(0, 100))
        response.destroy()
        return
      }
      response.end(body)
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    const port = typeof address === "object" && address !== null ? address.port : 0

    return {
      url: `http://127.0.0.1:${port}/payload.bin`,
      close: async () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        }),
    }
  }

  it("downloads, verifies and promotes the file", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    const server = await serve()

    try {
      await downloadVerified({ url: server.url, destination: file, bytes: body.length, sha256: digest })
      expect(await readFile(file)).toEqual(body)
    } finally {
      await server.close()
    }
  })

  it("reports progress up to the total size", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    const server = await serve()
    const seen: number[] = []

    try {
      await downloadVerified({
        url: server.url,
        destination: file,
        bytes: body.length,
        sha256: digest,
        onProgress: (received) => seen.push(received),
      })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.at(-1)).toBe(body.length)
    } finally {
      await server.close()
    }
  })

  it("resumes from a partial file", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    await writeFile(`${file}.part`, body.subarray(0, 1_000))

    const server = await serve()
    try {
      await downloadVerified({ url: server.url, destination: file, bytes: body.length, sha256: digest })
      expect(await readFile(file)).toEqual(body)
    } finally {
      await server.close()
    }
  })

  it("restarts when the server ignores the range header", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    await writeFile(`${file}.part`, body.subarray(0, 500))

    const server = await serve({ ignoreRange: true })
    try {
      await downloadVerified({ url: server.url, destination: file, bytes: body.length, sha256: digest })
      expect(await readFile(file)).toEqual(body)
    } finally {
      await server.close()
    }
  })

  it("rejects a corrupted download and removes the partial file", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    const server = await serve()

    try {
      await expect(
        downloadVerified({ url: server.url, destination: file, bytes: body.length, sha256: "0".repeat(64) }),
      ).rejects.toMatchObject({ code: "IO" })

      await expect(stat(file)).rejects.toThrow()
      await expect(stat(`${file}.part`)).rejects.toThrow()
    } finally {
      await server.close()
    }
  })

  it("fails when the transfer is truncated", async () => {
    const dir = await sandbox()
    const file = path.join(dir, "payload.bin")
    const server = await serve({ truncate: true })

    try {
      await expect(
        downloadVerified({ url: server.url, destination: file, bytes: body.length, sha256: digest }),
      ).rejects.toMatchObject({ code: "IO" })
    } finally {
      await server.close()
    }
  })
})
