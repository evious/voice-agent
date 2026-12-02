import { stat } from "node:fs/promises"
import { readFile, writeFile, copyFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { commandExists, exec } from "./exec.js"
import type { AppPaths } from "./paths.js"

/**
 * The VS Code extension is versioned separately from the CLI and published as
 * its own `vscode-v*` release, so `setup` can install it with one command and
 * a pinned hash.
 */
export const VSCODE_EXTENSION_VERSION = "0.5.0"
export const VSCODE_RELEASE_TAG = `vscode-v${VSCODE_EXTENSION_VERSION}`
export const VSIX_FILE = `local-voice-agent-${VSCODE_EXTENSION_VERSION}.vsix`
export const VSIX_URL = `https://github.com/evious/voice-agent/releases/download/${VSCODE_RELEASE_TAG}/${VSIX_FILE}`

/** Filled from the published release; verified before installing. */
export const VSIX_BYTES = 157_646
export const VSIX_SHA256 = "906aad55921100d4b5cdb974b18d5f8f81071957cc0f81b49418e927dc9408c4"

/**
 * Where the `code` CLI usually lives. Windows has no `code` on PATH for most
 * installs, and the real binary lives under a commit-named folder, so the
 * stable entry point is `bin/code.cmd`.
 */
export function codeCliCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA
    const programFiles = env.ProgramFiles ?? env["ProgramFiles(x86)"]
    const candidates: string[] = []

    if (local) {
      candidates.push(path.win32.join(local, "Programs", "Microsoft VS Code", "bin", "code.cmd"))
      candidates.push(path.win32.join(local, "Programs", "Microsoft VS Code Insiders", "bin", "code-insiders.cmd"))
    }
    if (programFiles) {
      candidates.push(path.win32.join(programFiles, "Microsoft VS Code", "bin", "code.cmd"))
      candidates.push(path.win32.join(programFiles, "Microsoft VS Code Insiders", "bin", "code-insiders.cmd"))
    }
    return candidates
  }

  if (platform === "darwin") {
    return [
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code",
    ]
  }

  return ["/usr/bin/code", "/usr/local/bin/code", "/snap/bin/code", "/usr/bin/codium"]
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** argv prefix that runs the CLI: `["cmd.exe", "/c", <code.cmd>]` on Windows. */
export async function findCodeCli(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[] | undefined> {
  for (const candidate of codeCliCandidates(platform, env)) {
    if (!(await isFile(candidate))) continue
    return platform === "win32" ? ["cmd.exe", "/c", candidate] : [candidate]
  }

  if (await commandExists(platform === "win32" ? "code.cmd" : "code")) {
    return [platform === "win32" ? "code.cmd" : "code"]
  }

  return undefined
}

export interface InstallExtensionResult {
  ok: boolean
  cli: string
  output: string
}

export interface McpServerConfig {
  type: "stdio"
  command: string
  args: string[]
}

/** How Copilot (and any VS Code MCP client) should launch the server. */
export function voiceAgentMcpServer(): McpServerConfig {
  return {
    type: "stdio",
    command: "npx",
    args: ["-y", "--package", "@evious/voice-agent", "voice-agent-mcp"],
  }
}

/**
 * User-level `mcp.json` locations. The remote server keeps its own user
 * profile, so a WSL window reads `~/.vscode-server/data/User/mcp.json`, not the
 * Windows one.
 */
export function userMcpCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = os.homedir(),
): string[] {
  if (platform === "win32") {
    const appData = env.APPDATA ?? path.win32.join(homedir, "AppData", "Roaming")
    return [
      path.win32.join(appData, "Code", "User", "mcp.json"),
      path.win32.join(appData, "Code - Insiders", "User", "mcp.json"),
    ]
  }

  if (platform === "darwin") {
    return [
      path.posix.join(homedir, "Library", "Application Support", "Code", "User", "mcp.json"),
      path.posix.join(homedir, "Library", "Application Support", "Code - Insiders", "User", "mcp.json"),
    ]
  }

  return [
    path.posix.join(homedir, ".vscode-server", "data", "User", "mcp.json"),
    path.posix.join(homedir, ".config", "Code", "User", "mcp.json"),
    path.posix.join(homedir, ".config", "Code - Insiders", "User", "mcp.json"),
  ]
}

export interface McpMergeResult {
  config: Record<string, unknown>
  changed: boolean
}

/** Add or replace one server without touching the others. */
export function mergeMcpConfig(
  existing: unknown,
  name: string,
  server: McpServerConfig,
): McpMergeResult {
  const document =
    typeof existing === "object" && existing !== null && !Array.isArray(existing)
      ? (JSON.parse(JSON.stringify(existing)) as Record<string, unknown>)
      : {}

  const servers =
    typeof document.servers === "object" && document.servers !== null && !Array.isArray(document.servers)
      ? (document.servers as Record<string, unknown>)
      : {}

  const current = servers[name]
  if (JSON.stringify(current) === JSON.stringify(server)) {
    document.servers = servers
    return { config: document, changed: false }
  }

  servers[name] = server
  document.servers = servers
  return { config: document, changed: true }
}

export interface EnsureMcpResult {
  path?: string
  changed: boolean
  backup?: string
}

/** First existing user profile, so callers can report the path up front. */
export async function resolveUserMcpPath(
  candidates: string[] = userMcpCandidates(),
): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      const info = await stat(path.dirname(candidate))
      if (info.isDirectory()) return candidate
    } catch {
      // Not installed with this flavour.
    }
  }
  return undefined
}

/**
 * Write the user-level MCP config. An empty file (VS Code creates one) and a
 * missing file are both treated as "no servers yet".
 */
export async function ensureUserMcpConfig(
  name: string,
  server: McpServerConfig,
  options: { dryRun?: boolean; candidates?: string[] } = {},
): Promise<EnsureMcpResult> {
  const target =
    options.candidates === undefined
      ? await resolveUserMcpPath()
      : await resolveUserMcpPath(options.candidates)

  if (!target) return { changed: false }

  let raw = ""
  try {
    raw = await readFile(target, "utf8")
  } catch {
    raw = ""
  }

  let existing: unknown = {}
  if (raw.trim()) {
    try {
      existing = JSON.parse(raw)
    } catch {
      return { path: target, changed: false }
    }
  }

  const merged = mergeMcpConfig(existing, name, server)
  if (!merged.changed) return { path: target, changed: false }

  if (options.dryRun) return { path: target, changed: true }

  let backup: string | undefined
  if (raw.trim()) {
    backup = `${target}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`
    await copyFile(target, backup)
  }

  await writeFile(target, `${JSON.stringify(merged.config, null, 2)}\n`, "utf8")
  return { path: target, changed: true, ...(backup === undefined ? {} : { backup }) }
}

/**
 * `code --install-extension <vsix> --force`.
 *
 * On Windows the CLI is a batch file, and driving it through cmd.exe is a
 * quoting minefield (`cmd /c "..."` strips quotes and refuses UNC working
 * directories). PowerShell with an argument array avoids both problems.
 */
export async function installExtension(
  vsix: string,
  cli: string[],
  paths: AppPaths,
): Promise<InstallExtensionResult> {
  const [command, ...prefix] = cli
  if (!command) throw new Error("empty code CLI")

  if (command.toLowerCase() === "cmd.exe") {
    const batch = prefix[prefix.length - 1] ?? "code.cmd"
    const { runPowerShell } = await import("../platforms/windows.js")
    try {
      const output = await runPowerShell(
        paths,
        "param($Cli, $Vsix)\n& $Cli --install-extension $Vsix --force | Out-String\n",
        [batch, vsix],
      )
      return { ok: true, cli: batch, output: output.trim() }
    } catch (error) {
      return {
        ok: false,
        cli: batch,
        output: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const result = await exec(command, [...prefix, "--install-extension", vsix, "--force"], {
    timeoutMs: 120_000,
  })
  return { ok: result.code === 0, cli: command, output: `${result.stdout}${result.stderr}`.trim() }
}
