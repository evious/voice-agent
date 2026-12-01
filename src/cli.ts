#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { stat } from "node:fs/promises"
import process from "node:process"

import { commandExists, exec } from "./core/exec.js"
import { formatVoiceError, isVoiceError, VoiceError } from "./core/errors.js"
import { appPaths, type AppPaths } from "./core/paths.js"

const HELP = `voice-agent - local voice dictation and read-aloud for AI agents

Usage:
  voice-agent <command> [options]

Commands:
  doctor            Check platform, paths and external tools
  version           Print the version
  help              Show this help

Options:
  --json            Machine-readable output (doctor)
  -h, --help        Show this help
  -v, --version     Print the version

Status: M0 scaffold. Dictation, speech and the MCP server land in M1-M4.
`

interface ToolReport {
  name: string
  found: boolean
  required: boolean
  version?: string
  hint?: string
}

interface DoctorReport {
  ok: boolean
  version: string
  node: string
  platform: NodeJS.Platform
  arch: string
  paths: AppPaths
  configExists: boolean
  tools: ToolReport[]
}

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      typeof parsed.version === "string"
    ) {
      return parsed.version
    }
  } catch {
    // Fall through: a broken install should still be able to say hello.
  }
  return "0.0.0"
}

function parseArgv(argv: string[]): { command: string | undefined; flags: Map<string, string | true> } {
  const flags = new Map<string, string | true>()
  let command: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue

    if (arg.startsWith("-")) {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith("-")) {
        flags.set(arg, next)
        index += 1
      } else {
        flags.set(arg, true)
      }
      continue
    }

    command ??= arg
  }

  return { command, flags }
}

async function probe(name: string, versionArgs?: string[]): Promise<string | undefined> {
  if (!versionArgs || !(await commandExists(name))) return undefined
  try {
    const result = await exec(name, versionArgs, { timeoutMs: 5_000, maxOutputBytes: 64 * 1024 })
    if (result.code !== 0) return undefined
    const firstLine = result.stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim()
    if (!firstLine) return undefined
    const version = /version\s+([^\s(]+)/i.exec(firstLine)?.[1]
    return (version ?? firstLine).slice(0, 60)
  } catch {
    return undefined
  }
}

async function collectTools(): Promise<ToolReport[]> {
  const isWindows = process.platform === "win32"

  const specs: Array<{ name: string; required: boolean; versionArgs?: string[]; hint?: string }> = isWindows
    ? [
        { name: "ffmpeg", required: true, versionArgs: ["-version"], hint: "winget install Gyan.FFmpeg" },
        {
          name: "powershell",
          required: true,
          versionArgs: ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
          hint: "Included with Windows",
        },
        { name: "ffplay", required: false, hint: "Ships with ffmpeg" },
        { name: "whisper-cli", required: false, hint: "Downloaded by `voice-agent models` (M2)" },
      ]
    : [
        { name: "ffmpeg", required: true, versionArgs: ["-version"], hint: "sudo apt install ffmpeg" },
        {
          name: "espeak-ng",
          required: false,
          versionArgs: ["--version"],
          hint: "sudo apt install espeak-ng",
        },
        { name: "spd-say", required: false, hint: "sudo apt install speech-dispatcher" },
        { name: "ffplay", required: false, hint: "Ships with ffmpeg" },
        { name: "whisper-cli", required: false, hint: "Downloaded by `voice-agent models` (M2)" },
        { name: "wl-copy", required: false, hint: "sudo apt install wl-clipboard" },
        { name: "xclip", required: false, hint: "sudo apt install xclip" },
      ]

  const tools: ToolReport[] = []
  for (const spec of specs) {
    const found = await commandExists(spec.name)
    const version = found ? await probe(spec.name, spec.versionArgs) : undefined
    tools.push({
      name: spec.name,
      found,
      required: spec.required,
      ...(version === undefined ? {} : { version }),
      ...(spec.hint === undefined ? {} : { hint: spec.hint }),
    })
  }

  if (!isWindows) {
    const localVoice = tools.find((tool) => tool.name === "espeak-ng")?.found === true ||
      tools.find((tool) => tool.name === "spd-say")?.found === true
    if (!localVoice) {
      const espeak = tools.find((tool) => tool.name === "espeak-ng")
      if (espeak) espeak.required = true
    }
  }

  return tools
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function runDoctor(json: boolean): Promise<number> {
  const paths = appPaths()
  const tools = await collectTools()
  const configExists = await fileExists(paths.configFile)
  const missing = tools.filter((tool) => tool.required && !tool.found)

  const report: DoctorReport = {
    ok: missing.length === 0,
    version: readVersion(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    paths,
    configExists,
    tools,
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }

  const lines: string[] = []
  lines.push(`voice-agent ${report.version}  (M0 scaffold)`)
  lines.push(`platform  ${report.platform} ${report.arch} - node ${report.node}`)
  lines.push(`config    ${paths.configFile}${configExists ? "" : "  (not created yet)"}`)
  lines.push(`cache     ${paths.cacheDir}`)
  lines.push(`models    ${paths.modelsDir}`)
  lines.push("")
  lines.push("tools")
  for (const tool of tools) {
    const status = tool.found ? "ok  " : "MISSING"
    const label = tool.name.padEnd(12)
    const suffix = tool.version ?? (tool.found ? "" : (tool.hint ?? ""))
    const required = tool.required ? " *" : ""
    lines.push(`  ${status} ${label} ${suffix}${required}`)
  }
  lines.push("")
  lines.push(`  * = required for this platform`)

  if (missing.length > 0) {
    const needsLocalVoice =
      report.platform !== "win32" && missing.some((tool) => tool.name === "espeak-ng")
    lines.push("")
    lines.push(`doctor failed: ${missing.map((tool) => tool.name).join(", ")} not found.`)
    lines.push(`fix: ${missing.map((tool) => tool.hint ?? tool.name).join(" ; ")}`)
    if (needsLocalVoice) lines.push("tip: one local speech engine is enough (espeak-ng or spd-say).")
  } else {
    lines.push("")
    lines.push("doctor: ok")
  }

  process.stdout.write(`${lines.join("\n")}\n`)
  return report.ok ? 0 : 1
}

async function main(argv: string[]): Promise<number> {
  const { command, flags } = parseArgv(argv)

  if (flags.has("--version") || flags.has("-v") || command === "version") {
    process.stdout.write(`${readVersion()}\n`)
    return 0
  }

  if (!command || command === "help" || flags.has("--help") || flags.has("-h")) {
    process.stdout.write(HELP)
    return 0
  }

  switch (command) {
    case "doctor":
      return await runDoctor(flags.has("--json"))
    default:
      process.stderr.write(`unknown command: ${command}\n\n${HELP}`)
      return 2
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    process.stderr.write(`${formatVoiceError(error)}\n`)
    process.exitCode = isVoiceError(error) ? 1 : 70
  })
