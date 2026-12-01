import { stat } from "node:fs/promises"

import { collectTools, type ToolReport } from "./deps.js"
import { loadConfig } from "./config.js"
import { binaryPath, isFileOfSize, modelById, modelPath, DEFAULT_MODEL_ID } from "./models.js"
import { isNemotronInstalled, isNemotronModelInstalled, nemotronBinaryPath, nemotronModelPath } from "./nemotron.js"
import { installedPiperVoices, isPiperInstalled, piperBinaryPath } from "./piper.js"
import type { AppPaths } from "./paths.js"

export interface DictationStatus {
  binary: string
  binaryInstalled: boolean
  model: string
  modelInstalled: boolean
  modelPath: string
  engine: "whisper" | "nemotron"
  nemotron: {
    binary: string
    binaryInstalled: boolean
    model: string
    modelInstalled: boolean
  }
}

export interface PiperStatus {
  binary: string
  binaryInstalled: boolean
  voices: string[]
}

export interface DoctorReport {
  ok: boolean
  version: string
  node: string
  platform: NodeJS.Platform
  arch: string
  paths: AppPaths
  configExists: boolean
  tools: ToolReport[]
  dictation: DictationStatus
  piper: PiperStatus
}

/** Everything `voice-agent doctor` and the `voice_doctor` tool report. */
export async function buildDoctorReport(paths: AppPaths, version: string): Promise<DoctorReport> {
  const tools = await collectTools()

  let configuredModel = DEFAULT_MODEL_ID
  let configuredAsr: "whisper" | "nemotron" = "whisper"
  try {
    const config = await loadConfig(paths)
    configuredModel = config.model
    configuredAsr = config.asr
  } catch {
    // An invalid config must not break the doctor: report the default.
  }

  const modelSpec = modelById(configuredModel)
  const binary = binaryPath(paths)
  const model = modelPath(paths, modelSpec.id)

  const report: DoctorReport = {
    ok: tools.every((tool) => !tool.required || tool.found),
    version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    paths,
    configExists: await exists(paths.configFile),
    tools,
    dictation: {
      binary,
      binaryInstalled: await exists(binary),
      model: modelSpec.id,
      modelInstalled: await isFileOfSize(model, modelSpec.bytes),
      modelPath: model,
      engine: configuredAsr,
      nemotron: {
        binary: nemotronBinaryPath(paths),
        binaryInstalled: await isNemotronInstalled(paths),
        model: "nemotron q8_0",
        modelInstalled: await isNemotronModelInstalled(paths),
      },
    },
    piper: {
      binary: piperBinaryPath(paths),
      binaryInstalled: await isPiperInstalled(paths),
      voices: (await installedPiperVoices(paths)).map((voice) => voice.id),
    },
  }

  return report
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}
