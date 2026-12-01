import { createHash, type Hash } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, rename, rm, stat } from "node:fs/promises"
import path from "node:path"

import { VoiceError } from "./errors.js"
import { execOrThrow } from "./exec.js"
import { ensureDir, type AppPaths } from "./paths.js"

export interface ModelSpec {
  id: string
  file: string
  bytes: number
  sha256: string
  label: string
}

export const DEFAULT_MODEL_ID = "base-q5_1"

/**
 * Pinned and hashed. Sizes and hashes come from the Hugging Face index
 * (`ggml-org/whisper.cpp`), so a corrupted or swapped file is rejected.
 */
export const MODELS: readonly ModelSpec[] = [
  {
    id: "tiny-q5_1",
    file: "ggml-tiny-q5_1.bin",
    bytes: 32_152_673,
    sha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
    label: "tiny q5_1 (32 MB, fastest, least accurate)",
  },
  {
    id: "base-q5_1",
    file: "ggml-base-q5_1.bin",
    bytes: 59_707_625,
    sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    label: "base q5_1 (57 MB, recommended)",
  },
  {
    id: "small-q5_1",
    file: "ggml-small-q5_1.bin",
    bytes: 190_085_487,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    label: "small q5_1 (181 MB, more accurate, slower)",
  },
]

const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main"
const WHISPER_RELEASE = "v1.9.2"
const WHISPER_RELEASE_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE}`

export interface BinarySpec {
  url: string
  bytes: number
  sha256: string
  archive: "tar.gz" | "zip"
  /** Path of the CLI inside the extracted directory. */
  binary: string
  name: string
}

/**
 * Official whisper.cpp binaries, pinned by release and hash.
 *
 * The Linux tarball has a single wrapper directory, so it is extracted with
 * `--strip-components=1`; the Windows zip already starts at `Release/`.
 */
export function binarySpec(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): BinarySpec {
  if (platform === "win32") {
    return {
      name: "windows-x64",
      url: `${WHISPER_RELEASE_URL}/whisper-bin-x64.zip`,
      bytes: 8_194_445,
      sha256: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a",
      archive: "zip",
      binary: path.win32.join("Release", "whisper-cli.exe"),
    }
  }

  if (platform === "linux" && arch === "arm64") {
    return {
      name: "linux-arm64",
      url: `${WHISPER_RELEASE_URL}/whisper-bin-ubuntu-arm64.tar.gz`,
      bytes: 4_572_842,
      sha256: "7e26fa6a36d9174d5c0bf033ccbc026c3b5e569e2ee787058241346ef5392719",
      archive: "tar.gz",
      binary: "whisper-cli",
    }
  }

  if (platform === "linux") {
    return {
      name: "linux-x64",
      url: `${WHISPER_RELEASE_URL}/whisper-bin-ubuntu-x64.tar.gz`,
      bytes: 9_497_583,
      sha256: "46811a3ecf584307480a220b9ef5ff81b7b22dc41577cbc274ce3afc61f753b1",
      archive: "tar.gz",
      binary: "whisper-cli",
    }
  }

  throw new VoiceError({
    code: "UNSUPPORTED",
    message: `No whisper.cpp build for ${platform}/${arch}.`,
    nextStep: "Windows x64 and Linux x64/arm64 are supported in v0.1.",
  })
}

export function modelById(id: string): ModelSpec {
  const spec = MODELS.find((model) => model.id === id)
  if (!spec) {
    throw new VoiceError({
      code: "NO_MODEL",
      message: `Unknown model "${id}".`,
      nextStep: `Use one of: ${MODELS.map((model) => model.id).join(", ")}.`,
    })
  }
  return spec
}

export function binaryDir(paths: AppPaths, platform: NodeJS.Platform = process.platform): string {
  return path.join(paths.cacheDir, "whisper", binarySpec(platform).name)
}

export function binaryPath(paths: AppPaths, platform: NodeJS.Platform = process.platform): string {
  return path.join(binaryDir(paths, platform), binarySpec(platform).binary)
}

export function modelPath(paths: AppPaths, id: string): string {
  return path.join(paths.modelsDir, modelById(id).file)
}

export async function isFileOfSize(file: string, bytes: number): Promise<boolean> {
  try {
    const info = await stat(file)
    return info.isFile() && info.size === bytes
  } catch {
    return false
  }
}

export interface DownloadOptions {
  url: string
  destination: string
  bytes: number
  sha256: string
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
}

/**
 * Download to `<destination>.part` with resume and verify the sha256 before
 * promoting it. A partial download from an earlier run is hashed first, so the
 * final digest is still computed over the whole file.
 */
export async function downloadVerified(options: DownloadOptions): Promise<void> {
  const part = `${options.destination}.part`
  await ensureDir(path.dirname(options.destination))

  let existing = 0
  try {
    existing = (await stat(part)).size
  } catch {
    existing = 0
  }
  if (existing > options.bytes) {
    await rm(part, { force: true })
    existing = 0
  }

  let hash = createHash("sha256")
  if (existing > 0) await hashInto(part, hash)

  const headers: Record<string, string> = existing > 0 ? { Range: `bytes=${existing}-` } : {}
  let response: Response
  try {
    response = await fetch(options.url, { headers, signal: options.signal })
  } catch (error) {
    throw new VoiceError({
      code: "IO",
      message: `Could not reach ${options.url}.`,
      nextStep: "Check the network connection and retry; the download resumes where it stopped.",
      cause: error,
    })
  }

  let received = existing
  let resumed = existing > 0 && response.status === 206

  // The server ignored the range: restart from zero with a clean hash.
  if (existing > 0 && !resumed) {
    await rm(part, { force: true })
    existing = 0
    received = 0
    hash = createHash("sha256")
  }

  if (!response.ok && response.status !== 206) {
    throw new VoiceError({
      code: "IO",
      message: `Download failed (HTTP ${response.status}): ${options.url}`,
      nextStep: "Check the network connection and retry.",
    })
  }

  const handle = await open(part, resumed ? "a" : "w")
  try {
    let lastReport = 0
    try {
      for await (const chunk of bodyChunks(response)) {
        await handle.write(chunk)
        hash.update(chunk)
        received += chunk.length

        const now = Date.now()
        if (options.onProgress && (now - lastReport > 200 || received >= options.bytes)) {
          lastReport = now
          options.onProgress(received, options.bytes)
        }
      }
    } catch (error) {
      throw new VoiceError({
        code: "IO",
        message: "The download was interrupted.",
        nextStep: "Run the command again: the partial file is reused.",
        cause: error,
        details: { received, expected: options.bytes },
      })
    }
  } finally {
    await handle.close()
  }

  const digest = hash.digest("hex")
  if (digest !== options.sha256) {
    await rm(part, { force: true })
    throw new VoiceError({
      code: "IO",
      message: "The downloaded file does not match its checksum.",
      nextStep: "Retry the download; if it persists, the mirror served a different file.",
      details: { expected: options.sha256, actual: digest, url: options.url },
    })
  }

  await rename(part, options.destination)
}

export interface ProgressReporter {
  (message: string): void
}

/** Download + extract the whisper.cpp CLI once. Returns the binary path. */
export async function ensureBinary(
  paths: AppPaths,
  options: { onProgress?: ProgressReporter; signal?: AbortSignal } = {},
): Promise<string> {
  const spec = binarySpec()
  const target = binaryPath(paths)
  if (await existsNonEmpty(target)) return target

  const dir = binaryDir(paths)
  const archive = path.join(paths.cacheDir, "downloads", path.basename(spec.url))

  await downloadVerified({
    url: spec.url,
    destination: archive,
    bytes: spec.bytes,
    sha256: spec.sha256,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onProgress === undefined
      ? {}
      : {
          onProgress: (received, total) =>
            options.onProgress?.(`whisper.cpp ${formatBytes(received)} / ${formatBytes(total)}`),
        }),
  })

  await ensureDir(dir)
  if (spec.archive === "tar.gz") {
    await execOrThrow("tar", ["-xzf", archive, "-C", dir, "--strip-components=1"], {
      timeoutMs: 120_000,
    })
    await execOrThrow("chmod", ["755", target], { timeoutMs: 10_000 })
  } else {
    const { runPowerShell } = await import("../platforms/windows.js")
    await runPowerShell(
      paths,
      "param($Archive, $Destination)\nExpand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force\n",
      [archive, dir],
    )
  }

  await rm(archive, { force: true })
  return target
}

/** Download a model once. Size is checked on later runs; hashing is opt-in. */
export async function ensureModel(
  paths: AppPaths,
  id: string = DEFAULT_MODEL_ID,
  options: { onProgress?: ProgressReporter; verify?: boolean } = {},
): Promise<string> {
  const spec = modelById(id)
  const target = modelPath(paths, id)

  if (await isFileOfSize(target, spec.bytes) && !options.verify) return target

  if (options.verify && (await isFileOfSize(target, spec.bytes))) {
    const hash = createHash("sha256")
    await hashInto(target, hash)
    if (hash.digest("hex") === spec.sha256) return target
  }

  await downloadVerified({
    url: `${MODEL_BASE_URL}/${spec.file}`,
    destination: target,
    bytes: spec.bytes,
    sha256: spec.sha256,
    ...(options.onProgress === undefined
      ? {}
      : {
          onProgress: (received, total) =>
            options.onProgress?.(`${spec.id} ${formatBytes(received)} / ${formatBytes(total)}`),
        }),
  })

  return target
}

export interface ModelStatus {
  id: string
  label: string
  bytes: number
  installed: boolean
  path: string
}

export async function modelStatuses(paths: AppPaths): Promise<ModelStatus[]> {
  return await Promise.all(
    MODELS.map(async (model) => ({
      id: model.id,
      label: model.label,
      bytes: model.bytes,
      installed: await isFileOfSize(modelPath(paths, model.id), model.bytes),
      path: modelPath(paths, model.id),
    })),
  )
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function hashInto(file: string, hash: Hash): Promise<void> {
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer)
  }
}

async function* bodyChunks(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      if (value) yield value
    }
  } finally {
    reader.releaseLock()
  }
}

/** Size of a file, or 0 when it does not exist. */
async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}

async function existsNonEmpty(file: string): Promise<boolean> {
  return (await sizeOf(file)) > 0
}
