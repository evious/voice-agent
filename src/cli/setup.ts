import { stat } from "node:fs/promises"
import path from "node:path"

import { loadConfig, resolveLanguage } from "../core/config.js"
import { VoiceError } from "../core/errors.js"
import {
  binaryPath,
  downloadVerified,
  ensureBinary,
  ensureModel,
  isFileOfSize,
  modelById,
  modelPath,
} from "../core/models.js"
import {
  ensureNemotronBinary,
  ensureNemotronModel,
  isNemotronInstalled,
  isNemotronModelInstalled,
} from "../core/nemotron.js"
import { appPaths, ensureAppDirs } from "../core/paths.js"
import {
  ensurePiper,
  ensurePiperVoice,
  installedPiperVoices,
  piperVoiceForLanguage,
} from "../core/piper.js"
import {
  VSIX_BYTES,
  VSIX_FILE,
  VSIX_SHA256,
  VSIX_URL,
  ensureUserMcpConfig,
  findCodeCli,
  installExtension,
  resolveUserMcpPath,
  voiceAgentMcpServer,
} from "../core/vscode.js"
import { codexHome, ensureCodexMcpConfig } from "../core/codex.js"
import { hasFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

/**
 * One command that leaves a machine ready: engines, a voice and the VS Code
 * extension. Idempotent, and `--dry-run` prints the plan without touching the
 * network.
 */
export async function runSetup(args: ParsedArgs, io: Io): Promise<number> {
  const target = args.positionals[0] ?? "vscode"
  if (target !== "vscode" && target !== "codex") {
    throw new VoiceError({
      code: "CONFIG",
      message: `Unknown setup target "${target}".`,
      nextStep: "Use `voice-agent setup vscode` or `voice-agent setup codex`.",
    })
  }

  const paths = await ensureAppDirs(appPaths(io.env))
  const config = await loadConfig(paths)
  const language = resolveLanguage(config, io.env)
  const dryRun = hasFlag(args, "--dry-run")

  const plan: string[] = []

  if (config.asr === "nemotron") {
    if (!(await isNemotronInstalled(paths))) plan.push("Nemotron engine (~2 MB)")
    if (!(await isNemotronModelInstalled(paths))) plan.push("Nemotron model (~750 MB)")
  } else {
    if (!(await exists(binaryPath(paths)))) plan.push("whisper.cpp (~10 MB)")
    const spec = modelById(config.model)
    if (!(await isFileOfSize(modelPath(paths, spec.id), spec.bytes))) {
      plan.push(`${spec.id} (${Math.round(spec.bytes / 1_048_576)} MB)`)
    }
  }

  const hasPiperVoice = (await installedPiperVoices(paths)).length > 0
  const voice = piperVoiceForLanguage(language)
  if (!hasPiperVoice && voice) plan.push(`piper + ${voice.id} (~90 MB)`)

  const cli = target === "vscode" ? await findCodeCli(process.platform, io.env) : undefined
  const mcpPath = target === "vscode" ? await resolveUserMcpPath() : undefined
  const codex = target === "codex" ? await ensureCodexMcpConfig(codexHome(), { dryRun: true }) : undefined

  if (target === "vscode") {
    plan.push(cli ? `VS Code extension (${VSIX_FILE})` : `VS Code extension (${VSIX_FILE}, manual: code CLI not found)`)
    plan.push(
      mcpPath
        ? `MCP server for Copilot in ${mcpPath}`
        : "MCP server (VS Code user profile not found; open VS Code once and rerun)",
    )
  } else {
    plan.push(`MCP server for Codex in ${codex?.path ?? codexHome()}`)
  }

  io.out(`voice-agent setup (${language})\n\n`)
  for (const item of plan) io.out(`  - ${item}\n`)
  io.out("")

  if (dryRun) {
    io.out("dry run: nothing was downloaded\n")
    return 0
  }

  if (!hasFlag(args, "--yes") && io.isTTY) {
    const accepted = await io.confirm("Continue? [y/N] ")
    if (!accepted) {
      io.out("cancelled\n")
      return 1
    }
  }

  const progress = (message: string): void => io.err(`\r  ${message}`)
  const finishProgress = (): void => io.err("\n")

  try {
    if (config.asr === "nemotron") {
      await ensureNemotronBinary(paths, { onProgress: progress })
      await ensureNemotronModel(paths, { onProgress: progress })
    } else {
      await ensureBinary(paths, { onProgress: progress })
      await ensureModel(paths, config.model, { onProgress: progress })
    }

    if (!hasPiperVoice && voice) {
      await ensurePiper(paths, { onProgress: progress })
      await ensurePiperVoice(paths, voice.id, { onProgress: progress })
    }
  } finally {
    finishProgress()
  }

  if (target === "codex") {
    const result = await ensureCodexMcpConfig(codexHome())
    if (result.changed) {
      io.out(`Codex MCP server registered in ${result.path}${result.backup === undefined ? "" : ` (backup: ${result.backup})`}\n`)
    } else {
      io.out(`Codex MCP server already configured in ${result.path}\n`)
    }
    io.out("\nready. Restart Codex to load the server.\n")
    return 0
  }

  const vsix = await downloadVsix(paths, io, progress)
  finishProgress()

  if (cli) {
    const result = await installExtension(vsix, cli, paths)
    if (!result.ok) {
      io.err(`warning: the extension installer failed (${result.output.slice(-300)})\n`)
      io.out(`install it manually: code --install-extension "${vsix}"\n`)
      return 1
    }
    io.out(`extension installed with ${result.cli}\n`)
  } else {
    io.out(`VS Code CLI not found. Install the extension manually:\n  code --install-extension "${vsix}"\n`)
  }

  const mcp = await ensureUserMcpConfig("voice-agent", voiceAgentMcpServer(), { dryRun })
  if (mcp.changed && mcp.path) {
    io.out(`MCP server registered in ${mcp.path}${mcp.backup === undefined ? "" : ` (backup: ${mcp.backup})`}\n`)
  } else if (mcp.path) {
    io.out(`MCP server already configured in ${mcp.path}\n`)
  } else {
    io.err("warning: VS Code user profile not found; open VS Code once and rerun setup\n")
  }

  io.out("\nready. Reload VS Code (Ctrl+Shift+P -> Reload Window).\n")
  return 0
}

async function downloadVsix(
  paths: ReturnType<typeof appPaths>,
  io: Io,
  progress: (message: string) => void,
): Promise<string> {
  const target = path.join(paths.cacheDir, "vscode", VSIX_FILE)

  if ((await exists(target)) && (await fileSize(target)) === VSIX_BYTES) {
    io.out(`using ${target}\n`)
    return target
  }

  await downloadVerified({
    url: VSIX_URL,
    destination: target,
    bytes: VSIX_BYTES,
    sha256: VSIX_SHA256,
    onProgress: (received, total) => progress(`extension ${Math.round(received / 1024)} KB / ${Math.round(total / 1024)} KB`),
  })

  return target
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}
