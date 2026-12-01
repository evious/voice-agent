import type { Voice } from "./types.js"
import { VoiceError } from "./errors.js"

function base(value: string): string {
  return (value.split(/[._-]/)[0] ?? "").trim().toLowerCase()
}

/** `es-ES`, `es_ES`, `es` all match a request for `es`. */
export function matchesLanguage(voiceLanguage: string, requested: string): boolean {
  const want = base(requested)
  if (!want) return true
  return base(voiceLanguage) === want
}

/** Voices for `language`; falls back to every voice when nothing matches. */
export function filterVoices(voices: readonly Voice[], language: string): Voice[] {
  const matching = voices.filter((voice) => matchesLanguage(voice.language, language))
  return matching.length > 0 ? matching : [...voices]
}

/** Locale hint for voice selection, from the environment. */
export function localeFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.LC_ALL ?? env.LC_MESSAGES ?? env.LANG
  if (!raw) return undefined
  const normalized = normalizeLocale(raw)
  if (!normalized || normalized === "c" || normalized === "posix") return undefined
  return normalized
}

/** Canonical variant per base language, used when no exact match exists. */
const CANONICAL: Record<string, string> = {
  en: "en-us",
  es: "es",
  pt: "pt-br",
  fr: "fr",
  de: "de",
  it: "it",
}

/** `en_US.UTF-8` -> `en-us`, `es_ES@euro` -> `es-es`, `es-419` -> `es-419`. */
export function normalizeLocale(value: string): string {
  const base = (value.split("@")[0] ?? "").split(".")[0] ?? ""
  return base.replace(/_/g, "-").toLowerCase()
}

/**
 * Pick the default voice for a language.
 *
 * Order: identical language id, then the user's region (`en_GB` -> `en-gb`),
 * then a canonical variant (`en` -> `en-us`), then any voice of that language.
 * Without this, espeak's alphabetical list makes "English (Caribbean)" the
 * default for English users, which is exactly as surprising as it sounds.
 */
export function defaultVoice(
  voices: readonly Voice[],
  language: string,
  locale?: string,
): Voice | undefined {
  const want = language.toLowerCase()

  const exact = voices.find(
    (voice) => voice.id.toLowerCase() === want || voice.language.toLowerCase() === want,
  )
  if (exact) return exact

  if (locale) {
    const region = normalizeLocale(locale)
    const regional = voices.find((voice) => voice.id.toLowerCase() === region)
    if (regional) return regional
  }

  const canonical = CANONICAL[base(want)]
  if (canonical) {
    const preferred = voices.find((voice) => voice.id.toLowerCase() === canonical)
    if (preferred) return preferred
  }

  return voices.find((voice) => matchesLanguage(voice.language, want))
}

/**
 * Resolve `--voice` / config value.
 *
 * Accepts the id (`es`, `Microsoft Helena Desktop`) or the display name with
 * spaces (`Spanish (Spain)`), case-insensitively, then a unique prefix.
 */
export function resolveVoice(voices: readonly Voice[], requested: string): Voice {
  const needle = requested.trim().toLowerCase()
  if (!needle) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: "No voice was specified.",
      nextStep: "Pass --voice <id> or run `voice-agent voices`.",
    })
  }

  const byId = voices.find((voice) => voice.id.toLowerCase() === needle)
  if (byId) return byId

  const byName = voices.find((voice) => voice.name.toLowerCase() === needle)
  if (byName) return byName

  const prefixed = voices.filter(
    (voice) =>
      voice.id.toLowerCase().startsWith(needle) || voice.name.toLowerCase().startsWith(needle),
  )
  if (prefixed.length === 1 && prefixed[0]) return prefixed[0]

  const suggestions = voices
    .filter((voice) => voice.id.toLowerCase().includes(needle) || voice.name.toLowerCase().includes(needle))
    .slice(0, 5)
    .map((voice) => `${voice.id} (${voice.name})`)

  throw new VoiceError({
    code: "NO_VOICES",
    message: prefixed.length > 1
      ? `Voice "${requested}" is ambiguous: ${prefixed.map((voice) => voice.id).slice(0, 6).join(", ")}.`
      : `Voice "${requested}" was not found.`,
    nextStep: suggestions.length > 0
      ? `Did you mean: ${suggestions.join(", ")}?`
      : "Run `voice-agent voices` to list available voices.",
    details: { requested, available: voices.length },
  })
}
