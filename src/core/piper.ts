import { readFile, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"

import { wavDurationMs } from "./audio.js"
import { VoiceError } from "./errors.js"
import { exec, execOrThrow } from "./exec.js"
import { downloadVerified } from "./models.js"
import { ensureDir, type AppPaths } from "./paths.js"
import type { SpeechAdapter, SynthOptions, SynthResult, Voice } from "./types.js"

/**
 * piper 2023.11.14 is the last **MIT** release with standalone binaries and no
 * Python. The maintained fork (piper1-gpl) is GPL-3 and ships wheels only.
 */
const PIPER_RELEASE = "2023.11.14-2"
const PIPER_RELEASE_URL = `https://github.com/rhasspy/piper/releases/download/${PIPER_RELEASE}`
const VOICE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

export interface PiperBinarySpec {
  name: string
  url: string
  bytes: number
  sha256: string
  archive: "tar.gz" | "zip"
  executable: string
}

export interface PiperVoiceSpec {
  id: string
  name: string
  language: string
  /** Path inside the model repository. */
  dir: string
  /** File stem: `<file>.onnx` and `<file>.onnx.json`. */
  file: string
  bytes: number
  sha256: string
  jsonBytes: number
  jsonSha256: string
}

/**
 * Pinned voices, hashed. Sizes and sha256 for the models come from the
 * Hugging Face LFS index.
 */
export const PIPER_VOICES: readonly PiperVoiceSpec[] = [
  {
    id: "es_ES-davefx-medium",
    name: "Spanish (Spain) - davefx, medium",
    language: "es",
    dir: "es/es_ES/davefx/medium",
    file: "es_ES-davefx-medium",
    bytes: 63_221_984,
    sha256: "d2c9224e122321aac3c33343957fff4d0f465226cb74c66b0f520ca3f8c0dd07",
    jsonBytes: 6_175,
    jsonSha256: "7d82d069eccca0f87963bd23c33166fe1ef6d24a6b231543931bfe692397f256",
  },
  {
    id: "es_MX-claude-high",
    name: "Spanish (Mexico) - claude, high quality",
    language: "es",
    dir: "es/es_MX/claude/high",
    file: "es_MX-claude-high",
    bytes: 63_122_309,
    sha256: "3ef40a71ea63852cd8ab7e6fa7d2ecdcfa67a0b47c9c48e3f10e02ee02083ea0",
    jsonBytes: 4_963,
    jsonSha256: "1afc81f703c0e4cb3b4d7c0dca096b8b54a98806807f0170cf5eb5557723c12d",
  },
  {
    id: "es_ES-sharvard-medium",
    name: "Spanish (Spain) - sharvard, medium",
    language: "es",
    dir: "es/es_ES/sharvard/medium",
    file: "es_ES-sharvard-medium",
    bytes: 76_753_841,
    sha256: "234dc4cf0fdb53ccb76b9b2c4d7ef1330364762674c1b78c1b62d8608c528a54",
    jsonBytes: 6_160,
    jsonSha256: "c3d92a576c2fb5ac5120c9feeb6dd09e6577a564e20c75b91981ee1ceb441a90",
  },
  {
    id: "es_ES-carlfm-x_low",
    name: "Spanish (Spain) - carlfm, fast and small",
    language: "es",
    dir: "es/es_ES/carlfm/x_low",
    file: "es_ES-carlfm-x_low",
    bytes: 28_130_791,
    sha256: "d69677323a907cd4963f42b29c20a98b5d6bfa7f3e64df339915e4650c00d125",
    jsonBytes: 4_159,
    jsonSha256: "d9bdfa9ff01eb2bc9e62e7d2593939d1e4c4d8eb7cf75f972731539d12399966",
  },
  {
    id: "en_US-lessac-medium",
    name: "English (US) - lessac, medium",
    language: "en",
    dir: "en/en_US/lessac/medium",
    file: "en_US-lessac-medium",
    bytes: 63_201_294,
    sha256: "5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f",
    jsonBytes: 4_885,
    jsonSha256: "efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0",
  },
  {
    id: "en_GB-alba-medium",
    name: "English (GB) - alba, medium",
    language: "en",
    dir: "en/en_GB/alba/medium",
    file: "en_GB-alba-medium",
    bytes: 63_221_984,
    sha256: "1f9da809b6da1ef4190bb5dd6cce4f4af803274539e9cf9e0693085150bac3d7",
    jsonBytes: 6_295,
    jsonSha256: "ed4b1f015a8aae5eb26d4bdeed7b712c660f5698a0dd954aa6df9c8be60b900b",
  },
]

export const DEFAULT_PIPER_VOICE = "es_ES-davefx-medium"

/** Voice installed automatically per language when piper is missing. */
const PREFERRED_BY_LANGUAGE: Record<string, string> = {
  es: "es_ES-davefx-medium",
  en: "en_US-lessac-medium",
}

/** Preferred catalog voice for a language, if the catalog covers it. */
export function piperVoiceForLanguage(language: string): PiperVoiceSpec | undefined {
  const base = (language.split(/[._-]/)[0] ?? "").toLowerCase()
  const preferred = PREFERRED_BY_LANGUAGE[base]
  if (preferred) return PIPER_VOICES.find((voice) => voice.id === preferred)
  return PIPER_VOICES.find((voice) => voice.language === base)
}

export function piperBinarySpec(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): PiperBinarySpec {
  if (platform === "win32") {
    return {
      name: "windows-x64",
      url: `${PIPER_RELEASE_URL}/piper_windows_amd64.zip`,
      bytes: 22_477_236,
      sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
      archive: "zip",
      executable: "piper.exe",
    }
  }

  if (platform === "linux" && arch === "arm64") {
    return {
      name: "linux-arm64",
      url: `${PIPER_RELEASE_URL}/piper_linux_aarch64.tar.gz`,
      bytes: 26_004_717,
      sha256: "fea0fd2d87c54dbc7078d0f878289f404bd4d6eea6e7444a77835d1537ab88eb",
      archive: "tar.gz",
      executable: "piper",
    }
  }

  if (platform === "linux") {
    return {
      name: "linux-x64",
      url: `${PIPER_RELEASE_URL}/piper_linux_x86_64.tar.gz`,
      bytes: 26_460_462,
      sha256: "a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992",
      archive: "tar.gz",
      executable: "piper",
    }
  }

  throw new VoiceError({
    code: "UNSUPPORTED",
    message: `No piper build for ${platform}/${arch}.`,
    nextStep: "Windows x64 and Linux x64/arm64 are supported.",
  })
}

export function piperVoiceById(id: string): PiperVoiceSpec {
  const voice = PIPER_VOICES.find((candidate) => candidate.id === id)
  if (!voice) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: `Unknown piper voice "${id}".`,
      nextStep: `Available: ${PIPER_VOICES.map((candidate) => candidate.id).join(", ")}.`,
    })
  }
  return voice
}

export function piperRoot(paths: AppPaths): string {
  return path.join(paths.cacheDir, "piper")
}

export function piperBinaryDir(paths: AppPaths): string {
  return path.join(piperRoot(paths), piperBinarySpec().name)
}

export function piperBinaryPath(paths: AppPaths): string {
  return path.join(piperBinaryDir(paths), "piper", piperBinarySpec().executable)
}

export function piperEspeakData(paths: AppPaths): string {
  return path.join(piperBinaryDir(paths), "piper", "espeak-ng-data")
}

export function piperVoiceDir(paths: AppPaths): string {
  return path.join(paths.modelsDir, "piper")
}

export function piperVoiceModelPath(paths: AppPaths, id: string): string {
  return path.join(piperVoiceDir(paths), `${piperVoiceById(id).file}.onnx`)
}

export function piperVoiceConfigPath(paths: AppPaths, id: string): string {
  return path.join(piperVoiceDir(paths), `${piperVoiceById(id).file}.patched.json`)
}

/**
 * The 2023 binary rejects phoneme maps with entries longer than one codepoint.
 * Newer voices add English diphthongs (`aɪ`, `oʊ`...); dropping those keys is
 * safe for Spanish text and makes the voice usable again.
 */
export function sanitizePiperConfig(raw: unknown): { config: Record<string, unknown>; removed: string[] } {
  if (typeof raw !== "object" || raw === null) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: "The piper voice config is not a JSON object.",
      nextStep: "Delete the voice from the cache and download it again.",
    })
  }

  const copy = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
  const map = copy.phoneme_id_map
  const removed: string[] = []

  if (typeof map === "object" && map !== null) {
    for (const key of Object.keys(map)) {
      if ([...key].length > 1) {
        delete (map as Record<string, unknown>)[key]
        removed.push(key)
      }
    }
  }

  return { config: copy, removed }
}

/** piper uses `--length_scale` (higher = slower); our `rate` is the inverse. */
export function lengthScale(rate: number): number {
  const clamped = Math.min(2, Math.max(0.5, Number.isFinite(rate) ? rate : 1))
  return Math.round((1 / clamped) * 1000) / 1000
}

export function piperSampleRate(config: unknown): number {
  if (typeof config !== "object" || config === null) return 22_050
  const audio = (config as { audio?: { sample_rate?: unknown } }).audio
  return typeof audio?.sample_rate === "number" ? audio.sample_rate : 22_050
}

export async function isPiperInstalled(paths: AppPaths): Promise<boolean> {
  return (await fileSize(piperBinaryPath(paths))) > 0
}

export async function installedPiperVoices(paths: AppPaths): Promise<PiperVoiceSpec[]> {
  const installed: PiperVoiceSpec[] = []
  for (const voice of PIPER_VOICES) {
    if ((await fileSize(piperVoiceModelPath(paths, voice.id))) === voice.bytes) installed.push(voice)
  }
  return installed
}

export async function isPiperReady(paths: AppPaths): Promise<boolean> {
  if (!(await isPiperInstalled(paths))) return false
  return (await installedPiperVoices(paths)).length > 0
}

/**
 * Validate a `voice` value before saving it.
 *
 * Unknown ids are allowed (system voices have names like "Microsoft Helena
 * Desktop"), but a piper id that is not downloaded would fail minutes later
 * during `speak`, so it is rejected here with the exact command to fix it.
 */
export async function assertPiperVoiceSelectable(paths: AppPaths, voiceId: string): Promise<void> {
  const spec = PIPER_VOICES.find((voice) => voice.id === voiceId)
  if (!spec) return

  if ((await fileSize(piperVoiceModelPath(paths, spec.id))) === spec.bytes) return

  throw new VoiceError({
    code: "NO_VOICES",
    message: `The piper voice "${spec.id}" is not downloaded yet.`,
    nextStep: `Run \`voice-agent voices install ${spec.id}\` (${(spec.bytes / 1_048_576).toFixed(0)} MB), then set it again.`,
    details: { voice: spec.id, installCommand: `voice-agent voices install ${spec.id}` },
  })
}

export interface PiperInstallOptions {
  onProgress?: (message: string) => void
  signal?: AbortSignal
}

/** Download and unpack the piper binary once. */
export async function ensurePiper(
  paths: AppPaths,
  options: PiperInstallOptions = {},
): Promise<string> {
  const target = piperBinaryPath(paths)
  if ((await fileSize(target)) > 0) return target

  const spec = piperBinarySpec()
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
            options.onProgress?.(`piper ${formatBytes(received)} / ${formatBytes(total)}`),
        }),
  })

  const dir = piperBinaryDir(paths)
  await ensureDir(dir)

  if (spec.archive === "tar.gz") {
    await execOrThrow("tar", ["-xzf", archive, "-C", dir], { timeoutMs: 180_000 })
    await execOrThrow("chmod", ["755", target], { timeoutMs: 10_000 })
  } else {
    const { runPowerShell } = await import("../platforms/windows.js")
    await runPowerShell(
      paths,
      "param($Archive, $Destination)\nExpand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force\n",
      [archive, dir],
    )
  }

  await rm(archive)
  return target
}

export interface PiperVoiceFiles {
  model: string
  config: string
  sampleRate: number
}

/** Download a voice and write the sanitized config next to it. */
export async function ensurePiperVoice(
  paths: AppPaths,
  id: string,
  options: PiperInstallOptions = {},
): Promise<PiperVoiceFiles> {
  const spec = piperVoiceById(id)
  const dir = piperVoiceDir(paths)
  await ensureDir(dir)

  const model = piperVoiceModelPath(paths, id)
  const rawConfig = path.join(dir, `${spec.file}.onnx.json`)
  const patched = piperVoiceConfigPath(paths, id)

  const onProgress = options.onProgress

  if ((await fileSize(model)) !== spec.bytes) {
    await downloadVerified({
      url: `${VOICE_BASE_URL}/${spec.dir}/${spec.file}.onnx`,
      destination: model,
      bytes: spec.bytes,
      sha256: spec.sha256,
      ...(onProgress === undefined
        ? {}
        : { onProgress: (received, total) => onProgress(`${id} ${formatBytes(received)} / ${formatBytes(total)}`) }),
    })
  }

  if ((await fileSize(rawConfig)) !== spec.jsonBytes) {
    await downloadVerified({
      url: `${VOICE_BASE_URL}/${spec.dir}/${spec.file}.onnx.json`,
      destination: rawConfig,
      bytes: spec.jsonBytes,
      sha256: spec.jsonSha256,
    })
  }

  const parsed: unknown = JSON.parse(await readFile(rawConfig, "utf8"))
  const { config, removed } = sanitizePiperConfig(parsed)
  await writeFile(patched, `${JSON.stringify(config)}\n`, "utf8")

  if (removed.length > 0) {
    onProgress?.(`${id}: sanitized ${removed.length} multi-codepoint phonemes for piper ${PIPER_RELEASE}`)
  }

  return { model, config: patched, sampleRate: piperSampleRate(config) }
}

export async function listPiperVoices(paths: AppPaths): Promise<Voice[]> {
  const installed = await installedPiperVoices(paths)
  return installed.map((voice) => ({
    id: voice.id,
    name: voice.name,
    language: voice.language,
    engine: "piper" as const,
    meta: { quality: voice.id.split("-").at(-1) ?? "medium" },
  }))
}

export async function synthesizeWithPiper(
  paths: AppPaths,
  options: SynthOptions,
): Promise<SynthResult> {
  const id = options.voice?.id ?? DEFAULT_PIPER_VOICE
  const files = await ensurePiperVoice(paths, id)
  const binary = await ensurePiper(paths)

  const args = [
    "-m",
    files.model,
    "-c",
    files.config,
    "-f",
    options.outFile,
    "-q",
    "--espeak_data",
    piperEspeakData(paths),
  ]

  if (options.rate !== 1) args.push("--length_scale", String(lengthScale(options.rate)))

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (process.platform === "linux") {
    const dir = path.dirname(binary)
    env.LD_LIBRARY_PATH = [dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
  }

  const result = await exec(binary, args, {
    cwd: path.dirname(binary),
    env,
    input: `${options.text.replace(/\s*\n+\s*/g, " ").trim()}\n`,
    timeoutMs: 180_000,
    maxOutputBytes: 1024 * 1024,
  })

  if (result.code !== 0) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: `piper failed (exit ${String(result.code)}).`,
      nextStep: "Run `voice-agent doctor` and check the piper binary and voice files.",
      details: { stderr: result.stderr.slice(-2000), voice: id },
    })
  }

  const durationMs = await wavDurationMs(options.outFile)
  if (durationMs === null) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "piper produced no audio.",
      nextStep: "Try another voice, or re-download it with `voice-agent voices install <id>`.",
      details: { stderr: result.stderr.slice(-2000), voice: id },
    })
  }

  return { file: options.outFile, engine: "piper", voice: options.voice, durationMs }
}

export function createPiperAdapter(paths: AppPaths): SpeechAdapter {
  return {
    engine: "piper",
    listVoices: async () => await listPiperVoices(paths),
    synthesize: async (options) => await synthesizeWithPiper(paths, options),
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}
