import { readFile, rename, writeFile } from "node:fs/promises"
import { z } from "zod"

import { VoiceError } from "./errors.js"
import { ensureDir, type AppPaths } from "./paths.js"
import type { EngineId } from "./types.js"

export const ENGINE_IDS = ["auto", "system", "piper", "edge"] as const

export const ConfigSchema = z.object({
  /** `auto` follows the OS locale. */
  language: z.string().min(1).default("auto"),
  /** `auto` picks the best available engine; `system` is SAPI / espeak-ng. */
  engine: z.enum(ENGINE_IDS).default("auto"),
  /** Voice id from `voice-agent voices`, or null for the language default. */
  voice: z.string().nullable().default(null),
  /** Dictation model id; validated against the manifest when used. */
  model: z.string().min(1).default("base-q5_1"),
  /** Speech-to-text engine for dictation. */
  asr: z.enum(["whisper", "nemotron"]).default("whisper"),
  /** 1 = normal speed. */
  rate: z.number().min(0.5).max(2).default(1),
  /** Skip fenced code blocks when reading aloud. */
  skipCode: z.boolean().default(true),
  /** Silence that ends the utterance; `0` disables endpointing. */
  silenceMs: z.number().int().min(0).max(5_000).default(1_500),
  /** Dictation recording limit. */
  maxSeconds: z.number().int().min(5).max(300).default(60),
  /** What to do with dictated text: copy to the clipboard or nothing. */
  insert: z.enum(["copy", "none"]).default("copy"),
})

export type Config = z.infer<typeof ConfigSchema>

export const DEFAULT_CONFIG: Config = ConfigSchema.parse({})

export type EnginePreference = (typeof ENGINE_IDS)[number]

export async function loadConfig(paths: AppPaths): Promise<Config> {
  let raw: string
  try {
    raw = await readFile(paths.configFile, "utf8")
  } catch (error) {
    if (isMissingFile(error)) return { ...DEFAULT_CONFIG }
    throw new VoiceError({
      code: "CONFIG",
      message: `Could not read ${paths.configFile}: ${messageOf(error)}`,
      nextStep: "Check permissions on the config directory.",
      cause: error,
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new VoiceError({
      code: "CONFIG",
      message: `${paths.configFile} is not valid JSON.`,
      nextStep: "Fix the file or delete it to fall back to defaults.",
      cause: error,
    })
  }

  const result = ConfigSchema.safeParse(parsed)
  if (!result.success) {
    throw new VoiceError({
      code: "CONFIG",
      message: `${paths.configFile} has invalid values.`,
      nextStep: "Run `voice-agent config get` to see the expected shape.",
      details: { issues: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) },
    })
  }

  return result.data
}

export async function saveConfig(paths: AppPaths, config: Config): Promise<void> {
  const validated = ConfigSchema.parse(config)
  await ensureDir(paths.configDir)
  const temp = `${paths.configFile}.tmp-${process.pid}`
  await writeFile(temp, `${JSON.stringify(validated, null, 2)}\n`, "utf8")
  await rename(temp, paths.configFile)
}

/** `es_ES.UTF-8` -> `es`, `en-US` -> `en`. */
export function baseLanguage(value: string): string {
  return (value.split(/[._-]/)[0] ?? "").trim().toLowerCase()
}

/** Locale from the environment, if it looks usable. */
export function detectLocaleLanguage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [
    env.LC_ALL,
    env.LC_MESSAGES,
    env.LANG,
    // gettext-style preference list: "es_ES:en"
    env.LANGUAGE?.split(":")[0],
  ]
  const raw = candidates.find((value) => typeof value === "string" && value.trim().length > 0)
  if (!raw) return undefined
  const base = baseLanguage(raw)
  return /^[a-z]{2,3}$/.test(base) ? base : undefined
}

/** Config language, or the OS locale, or English. */
export function resolveLanguage(
  config: Pick<Config, "language">,
  env: NodeJS.ProcessEnv = process.env,
  localeHint?: string,
): string {
  if (config.language && config.language !== "auto") return baseLanguage(config.language)
  const fromEnv = detectLocaleLanguage(env)
  if (fromEnv) return fromEnv
  const fromHint = localeHint ? baseLanguage(localeHint) : ""
  return fromHint || "en"
}

/** Turn the config/CLI engine preference into a concrete engine. */
export function resolveEngineEngine(
  preference: EnginePreference,
  options: { piperAvailable?: boolean } = {},
): EngineId {
  if (preference === "auto") return options.piperAvailable ? "piper" : "system"
  return preference
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
