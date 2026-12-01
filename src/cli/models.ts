import { DEFAULT_MODEL_ID, ensureBinary, ensureModel, modelById, modelStatuses } from "../core/models.js"
import { ensureAppDirs, appPaths } from "../core/paths.js"
import { hasFlag, type ParsedArgs } from "./args.js"
import type { Io } from "./io.js"

export async function runModels(args: ParsedArgs, io: Io): Promise<number> {
  const action = args.positionals[0] ?? "list"

  if (action === "list") return await listModels(args, io)
  if (action === "download") return await downloadModels(args, io)

  io.err(`unknown models action: ${action}\n\nusage: voice-agent models [list|download [id]]\n`)
  return 2
}

async function listModels(args: ParsedArgs, io: Io): Promise<number> {
  const paths = await ensureAppDirs(appPaths(io.env))
  const statuses = await modelStatuses(paths)

  if (hasFlag(args, "--json")) {
    io.out(`${JSON.stringify({ models: statuses }, null, 2)}\n`)
    return 0
  }

  io.out("Dictation models (whisper.cpp):\n\n")
  for (const status of statuses) {
    const marker = status.id === DEFAULT_MODEL_ID ? "*" : " "
    const state = status.installed ? "installed" : "not downloaded"
    io.out(`${marker} ${status.id.padEnd(12)} ${state.padEnd(15)} ${status.label}\n`)
  }
  io.out("\n* = default. Download with `voice-agent models download [id]`.\n")
  return 0
}

async function downloadModels(args: ParsedArgs, io: Io): Promise<number> {
  const paths = await ensureAppDirs(appPaths(io.env))
  const id = args.positionals[1] ?? DEFAULT_MODEL_ID
  const spec = modelById(id)

  let active = false
  const onProgress = (message: string): void => {
    active = true
    io.err(`\r  ${message}`)
  }

  try {
    const binary = await ensureBinary(paths, { onProgress })
    const model = await ensureModel(paths, id, { onProgress })

    if (hasFlag(args, "--json")) {
      io.out(`${JSON.stringify({ binary, model, id: spec.id })}\n`)
    } else {
      io.out(`\nready\n  binary  ${binary}\n  model   ${model}\n`)
    }
    return 0
  } finally {
    if (active) io.err("\n")
  }
}
