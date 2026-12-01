import { randomUUID } from "node:crypto"
import { rm, writeFile } from "node:fs/promises"
import path from "node:path"

import { wavDurationMs } from "../core/audio.js"
import { VoiceError } from "../core/errors.js"
import { commandExists, exec } from "../core/exec.js"
import type { AppPaths } from "../core/paths.js"
import { ensureDir } from "../core/paths.js"
import type {
  PlatformAdapter,
  PlayerCommand,
  SpeechAdapter,
  SynthOptions,
  SynthResult,
  Voice,
} from "../core/types.js"

const POWERSHELL = "powershell"

const LOCALE_SCRIPT = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
[System.Globalization.CultureInfo]::CurrentUICulture.Name
`

const VOICES_SCRIPT = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $list = @(
    $synth.GetInstalledVoices() |
      Where-Object { $_.Enabled } |
      ForEach-Object {
        [pscustomobject]@{
          id = $_.VoiceInfo.Name
          name = $_.VoiceInfo.Name
          language = $_.VoiceInfo.Culture.Name
          gender = $_.VoiceInfo.Gender.ToString()
        }
      }
  )
  ConvertTo-Json -InputObject $list -Compress
} finally {
  $synth.Dispose()
}
`

const SYNTH_SCRIPT = `param(
  [Parameter(Mandatory = $true)][string]$OutFile,
  [Parameter(Mandatory = $true)][string]$TextFile,
  [int]$Rate = 0,
  [string]$VoiceName = ""
)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($VoiceName -ne "") { $synth.SelectVoice($VoiceName) }
  $synth.Rate = $Rate
  $text = [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)
  $synth.SetOutputToWaveFile($OutFile)
  $synth.Speak($text)
  $synth.SetOutputToNull()
} finally {
  $synth.Dispose()
}
Write-Output '{"ok":true}'
`

/** SAPI Rate is -10..10, where 0 is normal. */
export function sapiRate(rate: number): number {
  return Math.min(10, Math.max(-10, Math.round((rate - 1) * 10)))
}

export function parseSapiVoices(raw: string): Voice[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  const list = Array.isArray(parsed) ? parsed : [parsed]
  const voices: Voice[] = []

  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = typeof record.id === "string" ? record.id : undefined
    const language = typeof record.language === "string" ? record.language : undefined
    if (!id || !language) continue

    voices.push({
      id,
      name: typeof record.name === "string" ? record.name : id,
      language,
      engine: "system",
      ...(typeof record.gender === "string" ? { meta: { gender: record.gender } } : {}),
    })
  }

  return voices
}

/**
 * Run a PowerShell script from a temp file.
 *
 * Two Windows quirks are handled here and both were verified on a real
 * machine: scripts must be UTF-8 **with BOM** (otherwise PowerShell 5.1 reads
 * them as ANSI and mangles accents), and stdout must be forced to UTF-8 or it
 * arrives as CP850 and `ñ` becomes 0xA4.
 */
export async function runPowerShell(
  paths: AppPaths,
  script: string,
  args: string[],
): Promise<string> {
  await ensureDir(paths.tempDir).catch(() => {})
  const file = path.join(paths.tempDir, `va-${randomUUID()}.ps1`)

  try {
    await writeFile(file, `\uFEFF${script}`, "utf8")
  } catch (error) {
    throw new VoiceError({
      code: "IO",
      message: `Could not write a temporary script in ${paths.tempDir}.`,
      nextStep: "Check permissions on the cache directory.",
      cause: error,
    })
  }

  try {
    const result = await exec(
      POWERSHELL,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
      { timeoutMs: 120_000, maxOutputBytes: 2 * 1024 * 1024 },
    )

    if (result.code !== 0) {
      throw new VoiceError({
        code: "NO_ENGINE",
        message: `PowerShell exited with code ${String(result.code)}.`,
        nextStep: "Run `voice-agent doctor` and check the System.Speech voice packs.",
        details: { stderr: result.stderr.slice(-2000) },
      })
    }

    return result.stdout
  } finally {
    await rm(file, { force: true }).catch(() => {})
  }
}

async function listVoices(paths: AppPaths): Promise<Voice[]> {
  if (!(await commandExists(POWERSHELL))) {
    throw new VoiceError({
      code: "NO_ENGINE",
      message: "PowerShell was not found.",
      nextStep: "PowerShell ships with Windows; check that it is on PATH.",
    })
  }

  const voices = parseSapiVoices(await runPowerShell(paths, VOICES_SCRIPT, []))
  if (voices.length === 0) {
    throw new VoiceError({
      code: "NO_VOICES",
      message: "Windows has no System.Speech voices installed.",
      nextStep: "Settings -> Time & language -> Speech -> Add voices.",
    })
  }
  return voices
}

async function synthesize(paths: AppPaths, options: SynthOptions): Promise<SynthResult> {
  const textFile = path.join(paths.tempDir, `va-${randomUUID()}.txt`)
  await writeFile(textFile, options.text, "utf8")

  const args = [
    "-OutFile",
    options.outFile,
    "-TextFile",
    textFile,
    "-Rate",
    String(sapiRate(options.rate)),
  ]
  if (options.voice) args.push("-VoiceName", options.voice.id)

  try {
    await runPowerShell(paths, SYNTH_SCRIPT, args)
  } finally {
    await rm(textFile, { force: true }).catch(() => {})
  }

  return {
    file: options.outFile,
    engine: "system",
    voice: options.voice,
    durationMs: await wavDurationMs(options.outFile),
  }
}

async function player(file: string): Promise<PlayerCommand> {
  const override = process.env.VOICE_AGENT_PLAYER?.trim()
  if (override) return { command: override, args: [file] }

  if (await commandExists("ffplay")) {
    return { command: "ffplay", args: ["-nodisp", "-autoexit", "-loglevel", "quiet", file] }
  }

  throw new VoiceError({
    code: "NO_ENGINE",
    message: "ffplay was not found (it ships with ffmpeg).",
    nextStep: "Install ffmpeg: `winget install Gyan.FFmpeg`.",
  })
}

export function createPlatform(paths: AppPaths): PlatformAdapter {
  const speech: SpeechAdapter = {
    engine: "system",
    listVoices: async () => await listVoices(paths),
    synthesize: async (options) => await synthesize(paths, options),
  }

  return {
    name: "win32",
    speech,
    player,
    locale: async () => {
      const raw = (await runPowerShell(paths, LOCALE_SCRIPT, [])).trim()
      return raw.length > 0 ? raw : undefined
    },
  }
}
