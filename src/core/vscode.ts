import { stat } from "node:fs/promises"
import path from "node:path"

import { commandExists, exec } from "./exec.js"
import type { AppPaths } from "./paths.js"

/**
 * The VS Code extension is versioned separately from the CLI and published as
 * its own `vscode-v*` release, so `setup` can install it with one command and
 * a pinned hash.
 */
export const VSCODE_EXTENSION_VERSION = "0.2.0"
export const VSCODE_RELEASE_TAG = `vscode-v${VSCODE_EXTENSION_VERSION}`
export const VSIX_FILE = `voice-agent-${VSCODE_EXTENSION_VERSION}.vsix`
export const VSIX_URL = `https://github.com/evious/voice-agent/releases/download/${VSCODE_RELEASE_TAG}/${VSIX_FILE}`

/** Filled from the published release; verified before installing. */
export const VSIX_BYTES = 150_410
export const VSIX_SHA256 = "a110ffacd187b82ac06147f6d963420b9c0afee0f77749aef954f0fd33ad86cd"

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
