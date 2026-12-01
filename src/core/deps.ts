import { commandExists, exec } from "./exec.js"

export interface InstallPlan {
  /** Command to run, without sudo. */
  command: string
  args: string[]
  needsRoot: boolean
  /** Human-readable, copy-pasteable. */
  label: string
}

export interface ToolReport {
  name: string
  found: boolean
  required: boolean
  version?: string
  hint?: string
  install?: InstallPlan
}

export type PackageManagerId = "apt" | "dnf" | "pacman" | "zypper" | "winget"

export interface PackageManager {
  id: PackageManagerId
  command: string
  needsRoot: boolean
  installArgs: (pkg: string) => string[]
}

const MANAGERS: readonly PackageManager[] = [
  { id: "apt", command: "apt-get", needsRoot: true, installArgs: (pkg) => ["install", "-y", pkg] },
  { id: "dnf", command: "dnf", needsRoot: true, installArgs: (pkg) => ["install", "-y", pkg] },
  { id: "pacman", command: "pacman", needsRoot: true, installArgs: (pkg) => ["-S", "--noconfirm", pkg] },
  { id: "zypper", command: "zypper", needsRoot: true, installArgs: (pkg) => ["--non-interactive", "install", pkg] },
  { id: "winget", command: "winget", needsRoot: false, installArgs: (pkg) => ["install", "--id", pkg, "--accept-package-agreements", "--accept-source-agreements", "--silent"] },
]

/** Package names per manager. `null` means "not available there". */
const PACKAGES: Record<string, Partial<Record<PackageManagerId, string>>> = {
  "espeak-ng": { apt: "espeak-ng", dnf: "espeak-ng", pacman: "espeak-ng", zypper: "espeak-ng" },
  ffmpeg: { apt: "ffmpeg", dnf: "ffmpeg", pacman: "ffmpeg", zypper: "ffmpeg", winget: "Gyan.FFmpeg" },
  "wl-clipboard": { apt: "wl-clipboard", dnf: "wl-clipboard", pacman: "wl-clipboard", zypper: "wl-clipboard" },
}

export async function detectPackageManager(): Promise<PackageManager | null> {
  for (const manager of MANAGERS) {
    if (manager.id === "winget" && process.platform !== "win32") continue
    if (await commandExists(manager.command)) return manager
  }
  return null
}

export function installPlanFor(
  tool: string,
  manager: PackageManager | null,
): InstallPlan | undefined {
  if (!manager) return undefined
  const pkg = PACKAGES[tool]?.[manager.id]
  if (!pkg) return undefined

  const args = manager.installArgs(pkg)
  return {
    command: manager.command,
    args,
    needsRoot: manager.needsRoot,
    label: [manager.needsRoot ? "sudo" : "", manager.command, ...args].filter(Boolean).join(" "),
  }
}

async function probeVersion(name: string, versionArgs?: string[]): Promise<string | undefined> {
  if (!versionArgs) return undefined
  try {
    const result = await exec(name, versionArgs, { timeoutMs: 5_000, maxOutputBytes: 64 * 1024 })
    if (result.code !== 0) return undefined
    const firstLine = result.stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim()
    if (!firstLine) return undefined
    const version =
      /version\s+([^\s(]+)/i.exec(firstLine)?.[1] ??
      /\b(\d+\.\d+(?:\.\d+)?)\b/.exec(firstLine)?.[1]
    return (version ?? firstLine).slice(0, 60)
  } catch {
    return undefined
  }
}

interface ToolSpec {
  name: string
  required: boolean
  versionArgs?: string[]
  hint?: string
}

function platformSpecs(): ToolSpec[] {
  if (process.platform === "win32") {
    return [
      { name: "ffmpeg", required: true, versionArgs: ["-version"], hint: "winget install Gyan.FFmpeg" },
      { name: "powershell", required: true, versionArgs: ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], hint: "Included with Windows" },
      { name: "ffplay", required: false, hint: "Ships with ffmpeg" },
      { name: "whisper-cli", required: false, hint: "Downloaded by `voice-agent models` (M2)" },
    ]
  }

  return [
    { name: "ffmpeg", required: true, versionArgs: ["-version"], hint: "sudo apt install ffmpeg" },
    { name: "espeak-ng", required: true, versionArgs: ["--version"], hint: "sudo apt install espeak-ng" },
    { name: "ffplay", required: false, hint: "Ships with ffmpeg" },
    { name: "whisper-cli", required: false, hint: "Downloaded by `voice-agent models` (M2)" },
    { name: "wl-copy", required: false, hint: "sudo apt install wl-clipboard" },
    { name: "xclip", required: false, hint: "sudo apt install xclip" },
  ]
}

export async function collectTools(): Promise<ToolReport[]> {
  const manager = await detectPackageManager()
  const tools: ToolReport[] = []

  for (const spec of platformSpecs()) {
    const found = await commandExists(spec.name)
    const version = found ? await probeVersion(spec.name, spec.versionArgs) : undefined
    const install = found ? undefined : installPlanFor(spec.name, manager)
    tools.push({
      name: spec.name,
      found,
      required: spec.required,
      ...(version === undefined ? {} : { version }),
      ...(spec.hint === undefined ? {} : { hint: spec.hint }),
      ...(install === undefined ? {} : { install }),
    })
  }

  return tools
}
