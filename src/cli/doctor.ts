import { collectTools, type ToolReport } from "../core/deps.js"
import { binaryPath, isFileOfSize, modelById, modelPath, DEFAULT_MODEL_ID } from "../core/models.js"
import { execInteractive } from "../core/exec.js"
import { appPaths, type AppPaths } from "../core/paths.js"
import { stat } from "node:fs/promises"
import type { Io } from "./io.js"

export interface DoctorOptions {
  json: boolean
  fix: boolean
  yes: boolean
}

interface DictationReport {
  binary: string
  binaryInstalled: boolean
  model: string
  modelInstalled: boolean
  modelPath: string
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
  dictation: DictationReport
}

export async function runDoctor(
  version: string,
  options: DoctorOptions,
  io: Io,
): Promise<number> {
  const paths = appPaths(io.env)
  let tools = await collectTools()

  if (options.fix) {
    const missing = tools.filter((tool) => tool.required && !tool.found)
    if (missing.length > 0) {
      await fixMissing(missing, options, io)
      tools = await collectTools()
    }
  }

  const configExists = await exists(paths.configFile)
  const missing = tools.filter((tool) => tool.required && !tool.found)
  const modelSpec = modelById(DEFAULT_MODEL_ID)
  const dictation: DictationReport = {
    binary: binaryPath(paths),
    binaryInstalled: await exists(binaryPath(paths)),
    model: modelSpec.id,
    modelInstalled: await isFileOfSize(modelPath(paths, modelSpec.id), modelSpec.bytes),
    modelPath: modelPath(paths, modelSpec.id),
  }

  const report: DoctorReport = {
    ok: missing.length === 0,
    version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    paths,
    configExists,
    tools,
    dictation,
  }

  if (options.json) {
    io.out(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }

  const lines: string[] = []
  lines.push(`voice-agent ${version}`)
  lines.push(`platform  ${report.platform} ${report.arch} - node ${report.node}`)
  lines.push(`config    ${paths.configFile}${configExists ? "" : "  (defaults in use)"}`)
  lines.push(`cache     ${paths.cacheDir}`)
  lines.push("")
  lines.push("tools")
  for (const tool of tools) {
    const status = tool.found ? "ok     " : "MISSING"
    const label = tool.name.padEnd(12)
    const suffix = tool.version ?? (tool.found ? "" : (tool.hint ?? ""))
    lines.push(`  ${status} ${label} ${suffix}${tool.required ? " *" : ""}`)
    if (!tool.found && tool.install) {
      lines.push(`          fix: ${tool.install.label}`)
    }
  }
  lines.push("")
  lines.push("  * = required on this platform")

  lines.push("")
  lines.push("dictation")
  lines.push(
    `  ${dictation.binaryInstalled ? "ok     " : "MISSING"} whisper-cli  ${dictation.binary}`,
  )
  lines.push(
    `  ${dictation.modelInstalled ? "ok     " : "MISSING"} ${dictation.model.padEnd(12)} ${dictation.modelPath}`,
  )
  if (!dictation.binaryInstalled || !dictation.modelInstalled) {
    lines.push("          fix: voice-agent models download")
  }

  if (missing.length > 0) {
    lines.push("")
    lines.push(`doctor failed: missing ${missing.map((tool) => tool.name).join(", ")}`)
    lines.push(
      options.fix
        ? "fix: retry with --yes, or install manually with the commands above."
        : "fix: run `voice-agent doctor --fix` to install what can be installed automatically.",
    )
  } else {
    lines.push("")
    lines.push("doctor: ok")
  }

  io.out(`${lines.join("\n")}\n`)
  return report.ok ? 0 : 1
}

async function fixMissing(missing: ToolReport[], options: DoctorOptions, io: Io): Promise<void> {
  for (const tool of missing) {
    const plan = tool.install
    if (!plan) {
      io.err(`\n${tool.name} cannot be installed automatically. ${tool.hint ?? ""}\n`)
      continue
    }

    if (!options.yes) {
      if (!io.isTTY) {
        io.err(`\n${tool.name} is missing. Run: ${plan.label}\n`)
        continue
      }
      const accepted = await io.confirm(
        `\n${tool.name} is missing and is needed for local speech.\nInstall it now with: ${plan.label}  ? [y/N] `,
      )
      if (!accepted) {
        io.err(`skipped ${tool.name}\n`)
        continue
      }
    }

    const command = plan.needsRoot ? "sudo" : plan.command
    const args = plan.needsRoot ? [plan.command, ...plan.args] : plan.args
    io.err(`\nrunning: ${plan.label}\n`)

    try {
      const code = await execInteractive(command, args, { env: io.env })
      if (code !== 0) io.err(`${tool.name} install exited with code ${String(code)}.\n`)
    } catch (error) {
      io.err(`could not run ${plan.label}: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}
