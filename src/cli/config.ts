import type { z } from "zod"

import { ConfigSchema, DEFAULT_CONFIG, loadConfig, saveConfig } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import { modelById } from "../core/models.js"
import { appPaths } from "../core/paths.js"
import { assertPiperVoiceSelectable } from "../core/piper.js"
import { hasFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runConfig(args: ParsedArgs, io: Io): Promise<number> {
  const paths = appPaths(io.env)
  const action = args.positionals[0] ?? "get"

  if (action === "path") {
    io.out(`${paths.configFile}\n`)
    return 0
  }

  if (action === "get") {
    io.out(`${JSON.stringify(await loadConfig(paths), null, 2)}\n`)
    return 0
  }

  if (action === "set") {
    const key = args.positionals[1]
    const raw = args.positionals[2]

    if (!key || raw === undefined) {
      throw new VoiceError({
        code: "CONFIG",
        message: "usage: voice-agent config set <key> <value>",
        nextStep: `keys: ${Object.keys(DEFAULT_CONFIG).join(", ")}`,
      })
    }

    const shape = ConfigSchema.shape as Record<string, z.ZodTypeAny>
    const field = shape[key]
    if (!field) {
      throw new VoiceError({
        code: "CONFIG",
        message: `Unknown config key "${key}".`,
        nextStep: `keys: ${Object.keys(DEFAULT_CONFIG).join(", ")}`,
      })
    }

    const parsed = field.safeParse(coerce(raw))
    if (!parsed.success) {
      throw new VoiceError({
        code: "CONFIG",
        message: `Invalid value for "${key}": ${raw}`,
        nextStep: parsed.error.issues.map((issue) => issue.message).join("; "),
      })
    }

    // Catch typos in model ids before they fail a minute later, mid-dictation.
    if (key === "model" && typeof parsed.data === "string") modelById(parsed.data)
    // A piper voice that is not downloaded would fail at speak time.
    if (key === "voice" && typeof parsed.data === "string") {
      await assertPiperVoiceSelectable(paths, parsed.data)
    }

    const current = await loadConfig(paths)
    const next = ConfigSchema.parse({ ...current, [key]: parsed.data })
    await saveConfig(paths, next)

    if (hasFlag(args, "--json")) io.out(`${JSON.stringify({ key, value: parsed.data })}\n`)
    else io.out(`${key} = ${JSON.stringify(parsed.data)}\n`)
    return 0
  }

  throw new VoiceError({
    code: "CONFIG",
    message: `Unknown config action "${action}".`,
    nextStep: "Use `config get`, `config set <key> <value>` or `config path`.",
  })
}

/** CLI values arrive as strings; booleans, null and numbers are inferred. */
function coerce(raw: string): unknown {
  const value = raw.trim()
  if (value === "true") return true
  if (value === "false") return false
  if (value === "null") return null
  if (value !== "" && Number.isFinite(Number(value))) return Number(value)
  return value
}
