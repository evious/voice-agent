#!/usr/bin/env node
import { readFileSync } from "node:fs"
import process from "node:process"

import { processIo } from "./cli/io.js"
import { parseArgs, hasFlag } from "./cli/args.js"
import { runConfig } from "./cli/config.js"
import { runDictate } from "./cli/dictate.js"
import { runDoctor } from "./cli/doctor.js"
import { runMenu } from "./cli/menu.js"
import { runModels } from "./cli/models.js"
import { runSetup } from "./cli/setup.js"
import { runSpeak, runStop, runVoices } from "./cli/speech.js"
import { formatVoiceError, isVoiceError } from "./core/errors.js"

const HELP = `voice-agent - local voice dictation and read-aloud for AI agents

Usage:
  voice-agent <command> [options]

Speech:
  speak --text "..."          Read text aloud
  speak --file <path>         Read a file aloud
  speak --stdin               Read text piped on stdin
  stop                        Stop the active playback
  voices [--language es]      List installed voices

Dictation:
  dictate                     Record and transcribe (press Enter to stop)
  models [list|download [id]] Manage whisper.cpp and its models
  voices install [id]         Download the piper binary and a neural voice

Setup:
  setup vscode                Download engines + voice and install the extension
  doctor [--fix] [--json]     Check platform, paths and external tools
  menu                        Change language, engine, voice, model, rate
  config get                  Print the effective configuration
  config set <key> <value>    Change a value (voice, rate, language, ...)
  config path                 Print the config file path

MCP:
  voice-agent-mcp             MCP server over stdio (see README)

Options:
  --voice <id>                Voice id from \`voice-agent voices\`
  --engine system             Speech engine (piper/edge arrive later)
  --rate <n>                  Speed, 0.5 to 2 (default 1)
  --model <id>                Dictation model (default base-q5_1)
  --asr whisper|nemotron      Speech-to-text engine (default whisper)
  --max-seconds <n>           Dictation limit (default 60)
  --copy / --no-copy          Copy dictation to the clipboard
  --no-download               Never download models or binaries
  --no-skip-code              Read code blocks too
  --wait                      Block until playback finishes
  --json                      Machine-readable output
  -h, --help                  Show this help
  -v, --version               Print the version
`

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && "version" in parsed) {
      const { version } = parsed as { version?: unknown }
      if (typeof version === "string") return version
    }
  } catch {
    // A broken install should still be able to say hello.
  }
  return "0.0.0"
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv)
  const io = processIo()
  const version = readVersion()

  if (hasFlag(args, "--version", "-v") || args.command === "version") {
    io.out(`${version}\n`)
    return 0
  }

  if (!args.command || args.command === "help" || hasFlag(args, "--help", "-h")) {
    io.out(HELP)
    return 0
  }

  switch (args.command) {
    case "doctor":
      return await runDoctor(
        version,
        {
          json: hasFlag(args, "--json"),
          fix: hasFlag(args, "--fix"),
          yes: hasFlag(args, "--yes", "-y"),
        },
        io,
      )
    case "speak":
      return await runSpeak(args, io)
    case "dictate":
      return await runDictate(args, io)
    case "models":
      return await runModels(args, io)
    case "menu":
      return await runMenu(args, io)
    case "setup":
      return await runSetup(args, io)
    case "stop":
      return await runStop(args, io)
    case "voices":
      return await runVoices(args, io)
    case "config":
      return await runConfig(args, io)
    default:
      io.err(`unknown command: ${args.command}\n\n${HELP}`)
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
