import { randomUUID } from "node:crypto"
import { rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { VoiceError } from "./errors.js"
import { commandExists, exec, execOrThrow } from "./exec.js"
import { ensureDir, type AppPaths } from "./paths.js"

export interface ClipboardResult {
  method: string
}

const WINDOWS_SCRIPT = `param(
  [Parameter(Mandatory = $true)][string]$TextFile
)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
$text = [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)
Set-Clipboard -Value $text
`

/**
 * Copy text to the clipboard.
 *
 * On Linux the text goes through stdin (no temp file, no escaping); on Windows
 * a UTF-8 file plus a PowerShell script, because `clip.exe` mangles non-ASCII
 * characters and `-Command` argument encoding is unreliable.
 */
export async function copyToClipboard(paths: AppPaths, text: string): Promise<ClipboardResult> {
  if (!text.trim()) {
    throw new VoiceError({
      code: "EMPTY_TEXT",
      message: "There is nothing to copy.",
    })
  }

  if (process.platform === "win32") {
    const { runPowerShell } = await import("../platforms/windows.js")
    await ensureDir(paths.tempDir)
    const file = path.join(paths.tempDir, `clipboard-${randomUUID()}.txt`)
    await writeFile(file, text, "utf8")
    try {
      await runPowerShell(paths, WINDOWS_SCRIPT, [file])
    } finally {
      await rm(file, { force: true }).catch(() => {})
    }
    return { method: "set-clipboard" }
  }

  const wayland = Boolean(process.env.WAYLAND_DISPLAY)
  const candidates = wayland ? ["wl-copy", "xclip"] : ["xclip", "wl-copy"]

  for (const candidate of candidates) {
    if (!(await commandExists(candidate))) continue

    if (candidate === "wl-copy") {
      await execOrThrow("wl-copy", [], { input: text, timeoutMs: 10_000 })
    } else {
      await execOrThrow("xclip", ["-selection", "clipboard"], { input: text, timeoutMs: 10_000 })
    }
    return { method: candidate }
  }

  throw new VoiceError({
    code: "NO_ENGINE",
    message: "No clipboard tool found (tried wl-copy and xclip).",
    nextStep: "Install one: `sudo apt install wl-clipboard` or `sudo apt install xclip`.",
  })
}

/** Clipboard availability, used by doctor. */
export async function clipboardTool(): Promise<string | undefined> {
  if (process.platform === "win32") return "set-clipboard"
  const wayland = Boolean(process.env.WAYLAND_DISPLAY)
  for (const candidate of wayland ? ["wl-copy", "xclip"] : ["xclip", "wl-copy"]) {
    if (await commandExists(candidate)) return candidate
  }
  return undefined
}
