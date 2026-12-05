#!/usr/bin/env node
/**
 * MCP server over stdio.
 *
 * stdout belongs to the protocol: anything written there breaks the client.
 * Every log line goes to stderr, prefixed, and every tool returns JSON text.
 */
import { readFileSync } from "node:fs"
import process from "node:process"

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"

import { buildDoctorReport } from "./core/doctor.js"
import { ConfigSchema, loadConfig, saveConfig } from "./core/config.js"
import { dictate } from "./core/dictate.js"
import { VoiceError, toVoiceError } from "./core/errors.js"
import { ensureBinary, ensureModel, modelById } from "./core/models.js"
import { assertPiperVoiceSelectable, ensurePiper, ensurePiperVoice, piperVoiceById } from "./core/piper.js"
import { appPaths } from "./core/paths.js"
import { currentPlayback, stopPlayback } from "./core/playback.js"
import { speakText } from "./core/speech.js"

function log(message: string): void {
  process.stderr.write(`[voice-agent] ${message}\n`)
}

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && "version" in parsed) {
      const { version } = parsed as { version?: unknown }
      if (typeof version === "string") return version
    }
  } catch {
    // A broken install should still start.
  }
  return "0.0.0"
}

function json(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] }
}

function failure(error: unknown): {
  isError: true
  content: Array<{ type: "text"; text: string }>
} {
  const voiceError = toVoiceError(error)
  log(`${voiceError.code}: ${voiceError.message}`)
  return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(voiceError.toJSON(), null, 2) }] }
}

const server = new McpServer({ name: "voice-agent", version: readVersion() })

server.registerTool(
  "voice_dictate",
  {
    title: "Dictate",
    description:
      "Record from the microphone and return the transcribed text. Use it when the user asks to dictate, " +
      "says they will speak their next message, or asks you to listen. Recording stops after about a second " +
      "of silence or when maxSeconds is reached, so say something short first: the call blocks until then. " +
      "Returns {\"text\": \"...\"}; an empty text with empty=true means nothing was heard (not an error).",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      language: z
        .string()
        .optional()
        .describe("Base language such as 'es' or 'en'. Omit to auto-detect."),
      maxSeconds: z
        .number()
        .int()
        .min(3)
        .max(120)
        .optional()
        .describe("Hard limit for the recording. Defaults to 15."),
      copy: z
        .boolean()
        .optional()
        .describe("Also copy the transcription to the clipboard."),
      model: z
        .string()
        .optional()
        .describe("Transcription model id (base-q5_1, small-q5_1, tiny-q5_1). Defaults to the config."),
      asr: z
        .enum(["whisper", "nemotron"])
        .optional()
        .describe(
          "Speech-to-text engine. 'nemotron' is NVIDIA's multilingual streaming model: faster, " +
            "adds punctuation and capitalization, but needs a ~750 MB model on first use. " +
            "Defaults to the config (whisper).",
        ),
    },
  },
  async (args) => {
    try {
      const paths = appPaths()
      const result = await dictate(
        {
          ...(args.language === undefined ? {} : { language: args.language }),
          maxSeconds: args.maxSeconds ?? 15,
          ...(args.copy === undefined ? {} : { copy: args.copy }),
          ...(args.model === undefined ? {} : { modelId: args.model }),
          ...(args.asr === undefined ? {} : { asr: args.asr }),
        },
        paths,
      )

      return json({
        text: result.text,
        language: result.language,
        model: result.model,
        asr: result.asr,
        recordingMs: result.recordingMs,
        transcribeMs: result.transcribeMs,
        copied: result.copied,
        empty: result.empty,
        ...(result.empty
          ? { hint: "No speech was recognised. Ask the user to repeat, or call voice_doctor." }
          : {}),
      })
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_speak",
  {
    title: "Read aloud",
    description:
      "Read text aloud with the local system voice. Returns as soon as playback starts (it does not wait), " +
      "so you can call voice_stop later to interrupt it. Use it when the user asks you to read the last " +
      "answer, read something aloud, or speak a paragraph. The first call on a machine may download the " +
      "neural piper voice (~90 MB), which can take a minute. Markdown and code fences are removed by default.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      text: z.string().min(1).describe("The text to read aloud."),
      voice: z
        .string()
        .optional()
        .describe("Voice id from voice_doctor/voices. Omit for the language default."),
      rate: z.number().min(0.5).max(2).optional().describe("Speed, 1 is normal."),
      engine: z
        .enum(["system", "piper", "edge"])
        .optional()
        .describe(
          "Speech engine. 'piper' is the local neural voice (install with `voice-agent voices install`), " +
            "'system' is espeak-ng/SAPI. Defaults to the config, which prefers piper when installed.",
        ),
      skipCode: z
        .boolean()
        .optional()
        .describe("Skip fenced code blocks when reading. Defaults to true."),
    },
  },
  async (args) => {
    try {
      const paths = appPaths()
      const outcome = await speakText(paths, {
        text: args.text,
        ...(args.voice === undefined ? {} : { voiceId: args.voice }),
        ...(args.rate === undefined ? {} : { rate: args.rate }),
        ...(args.engine === undefined ? {} : { engine: args.engine }),
        ...(args.skipCode === undefined ? {} : { skipCode: args.skipCode }),
        onProgress: log,
      })

      return json({
        playing: true,
        pid: outcome.playback.record.pid,
        engine: outcome.playback.record.engine,
        voice: {
          id: outcome.voice.id,
          name: outcome.voice.name,
          language: outcome.voice.language,
        },
        language: outcome.language,
        rate: outcome.rate,
        durationMs: outcome.durationMs,
        ...(outcome.hint === undefined ? {} : { hint: outcome.hint }),
      })
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_stop",
  {
    title: "Stop speaking",
    description:
      "Stop the active read-aloud playback. Safe to call when nothing is playing: it returns stopped=false.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {},
  },
  async () => {
    try {
      const paths = appPaths()
      const active = await currentPlayback(paths)
      const stopped = await stopPlayback(paths)
      return json({ stopped, pid: active?.pid ?? null })
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_doctor",
  {
    title: "Voice diagnostics",
    description:
      "Report which speech engines, voices and dictation models are installed, plus the config and cache " +
      "paths. Use it when the user asks whether voice works, or after a voice tool fails, to get actionable " +
      "next steps instead of guessing.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {},
  },
  async () => {
    try {
      const paths = appPaths()
      return json(await buildDoctorReport(paths, readVersion()))
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_config_get",
  {
    title: "Read voice config",
    description:
      "Return the current voice-agent configuration: language, speech engine, voice, dictation model, rate " +
      "and whether code blocks are skipped.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {},
  },
  async () => {
    try {
      return json(await loadConfig(appPaths()))
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_config_set",
  {
    title: "Change voice config",
    description:
      "Update one or more voice settings and persist them. Only pass the keys you want to change; the rest " +
      "are kept. Use it when the user asks to configure the voice: change language, speech engine, voice, " +
      "dictation model (base-q5_1 / small-q5_1 / tiny-q5_1), dictation engine (asr: whisper or nemotron), " +
      "rate or skipCode. Returns the full configuration.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      language: z.string().optional().describe("'auto' or a base language such as 'es'."),
      engine: z.enum(["auto", "system", "piper", "edge"]).optional(),
      voice: z.string().nullable().optional().describe("Voice id, or null for the language default."),
      model: z.string().optional().describe("Dictation model id."),
      asr: z
        .enum(["whisper", "nemotron"])
        .optional()
        .describe(
          "Dictation engine: 'whisper' (default, small download) or 'nemotron' (faster, punctuation, " +
            "~750 MB model on first use).",
        ),
      rate: z.number().min(0.5).max(2).optional(),
      skipCode: z.boolean().optional(),
      maxSeconds: z.number().int().min(5).max(300).optional(),
    },
  },
  async (args) => {
    try {
      const paths = appPaths()
      const patch: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(args)) {
        if (value !== undefined) patch[key] = value
      }

      if (typeof patch.model === "string") modelById(patch.model)
      if (typeof patch.voice === "string") await assertPiperVoiceSelectable(paths, patch.voice)

      const current = await loadConfig(paths)
      const next = ConfigSchema.parse({ ...current, ...patch })
      await saveConfig(paths, next)
      return json(next)
    } catch (error) {
      return failure(error)
    }
  },
)

server.registerTool(
  "voice_install",
  {
    title: "Install voice assets",
    description:
      "Download a piper voice (~60 MB) or a dictation model (~57-181 MB). Files are verified against a " +
      "pinned checksum and downloads resume, so an interrupted call is safe to retry. Use it when the user " +
      "asks for a voice or model that is not installed yet; afterwards call voice_config_set to select it. " +
      "This can take a minute on a slow connection.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      voice: z
        .string()
        .optional()
        .describe("piper voice id, e.g. es_ES-davefx-medium or es_MX-claude-high."),
      model: z.string().optional().describe("dictation model id, e.g. small-q5_1."),
    },
  },
  async (args) => {
    if (!args.voice && !args.model) {
      return failure(
        new VoiceError({
          code: "CONFIG",
          message: "Nothing to install.",
          nextStep: "Pass a voice id, a model id, or both.",
        }),
      )
    }

    try {
      const paths = appPaths()
      const result: Record<string, unknown> = {}

      if (args.voice) {
        const spec = piperVoiceById(args.voice)
        const binary = await ensurePiper(paths, { onProgress: log })
        const files = await ensurePiperVoice(paths, spec.id, { onProgress: log })
        result.voice = { id: spec.id, binary, model: files.model }
      }

      if (args.model) {
        const spec = modelById(args.model)
        const binary = await ensureBinary(paths, { onProgress: log })
        const model = await ensureModel(paths, spec.id, { onProgress: log })
        result.model = { id: spec.id, binary, model }
      }

      return json(result)
    } catch (error) {
      return failure(error)
    }
  },
)

const transport = new StdioServerTransport()
await server.connect(transport)
log(`voice-agent MCP ready (${process.platform}/${process.arch})`)

process.on("SIGINT", () => {
  void server.close().finally(() => process.exit(0))
})
process.on("SIGTERM", () => {
  void server.close().finally(() => process.exit(0))
})
