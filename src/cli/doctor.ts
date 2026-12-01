import { buildDoctorReport, type DoctorReport } from "../core/doctor.js"
import { execInteractive } from "../core/exec.js"
import { collectTools, type ToolReport } from "../core/deps.js"
import { appPaths } from "../core/paths.js"
import type { Io } from "./io.js"

export interface DoctorOptions {
  json: boolean
  fix: boolean
  yes: boolean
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

  // buildDoctorReport re-collects tools; reuse the fixed list when there was one.
  const report = await buildDoctorReport(paths, version)
  report.tools = tools
  report.ok = tools.every((tool) => !tool.required || tool.found)

  if (options.json) {
    io.out(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }

  render(report, options, io)
  return report.ok ? 0 : 1
}

function render(report: DoctorReport, options: DoctorOptions, io: Io): void {
  const lines: string[] = []
  lines.push(`voice-agent ${report.version}`)
  lines.push(`platform  ${report.platform} ${report.arch} - node ${report.node}`)
  lines.push(`config    ${report.paths.configFile}${report.configExists ? "" : "  (defaults in use)"}`)
  lines.push(`cache     ${report.paths.cacheDir}`)
  lines.push("")
  lines.push("tools")
  for (const tool of report.tools) {
    const status = tool.found ? "ok     " : "MISSING"
    const label = tool.name.padEnd(12)
    const suffix = tool.version ?? (tool.found ? "" : (tool.hint ?? ""))
    lines.push(`  ${status} ${label} ${suffix}${tool.required ? " *" : ""}`)
    if (!tool.found && tool.install) lines.push(`          fix: ${tool.install.label}`)
  }

  lines.push("")
  lines.push("  * = required on this platform")

  lines.push("")
  lines.push(`dictation (asr: ${report.dictation.engine})`)
  lines.push(
    `  ${report.dictation.binaryInstalled ? "ok     " : "MISSING"} whisper-cli  ${report.dictation.binary}`,
  )
  lines.push(
    `  ${report.dictation.modelInstalled ? "ok     " : "MISSING"} ${report.dictation.model.padEnd(12)} ${report.dictation.modelPath}`,
  )
  if (!report.dictation.binaryInstalled || !report.dictation.modelInstalled) {
    lines.push("          fix: voice-agent models download")
  }

  lines.push("")
  lines.push("  nemotron (--asr nemotron)")
  lines.push(
    `  ${report.dictation.nemotron.binaryInstalled ? "ok     " : "MISSING"} transcribe-cli  ${report.dictation.nemotron.binary}`,
  )
  lines.push(
    `  ${report.dictation.nemotron.modelInstalled ? "ok     " : "MISSING"} nemotron model  (about 750 MB)`,
  )
  if (!report.dictation.nemotron.binaryInstalled || !report.dictation.nemotron.modelInstalled) {
    lines.push("          note: downloads on first use with --asr nemotron")
  }

  lines.push("")
  lines.push("speech engine")
  lines.push(
    `  ${report.piper.binaryInstalled ? "ok     " : "MISSING"} piper        ${report.piper.binary}`,
  )
  if (report.piper.voices.length > 0) {
    lines.push(`  ok      piper voices ${report.piper.voices.join(", ")}`)
  } else {
    lines.push("  MISSING piper voices none installed")
    lines.push("          fix: voice-agent voices install")
  }

  const missing = report.tools.filter((tool) => tool.required && !tool.found)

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
