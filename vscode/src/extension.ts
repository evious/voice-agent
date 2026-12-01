import { stat } from "node:fs/promises"
import path from "node:path"

import * as vscode from "vscode"

import type { Config } from "../../src/core/config.js"
import { loadConfig } from "../../src/core/config.js"
import { dictate } from "../../src/core/dictate.js"
import { binaryPath, isFileOfSize, modelById, modelPath } from "../../src/core/models.js"
import { isNemotronInstalled, isNemotronModelInstalled } from "../../src/core/nemotron.js"
import { appPaths, type AppPaths } from "../../src/core/paths.js"
import { stopPlayback } from "../../src/core/playback.js"
import { speakText } from "../../src/core/speech.js"
import { latestCopilotAnswer } from "../../src/core/transcript.js"
import { registerSettings } from "./settings.js"

type Phase = "idle" | "preparing" | "recording" | "transcribing"

interface Strings {
  dictate: string
  dictateTooltip: string
  stopDictate: string
  stopDictateTooltip: string
  read: string
  readTooltip: string
  stopRead: string
  stopReadTooltip: string
  preparing: string
  transcribing: string
  copied: string
  noSpeech: string
  noAnswer: string
  installWhisper: string
  installNemotron: string
  installQuestion: (what: string) => string
  install: string
  cancel: string
}

const ES: Strings = {
  dictate: "$(mic) Dictar",
  dictateTooltip: "Grabar y pegar la transcripción",
  stopDictate: "$(stop) Parar dictado",
  stopDictateTooltip: "Parar y transcribir",
  read: "$(unmute) Leer",
  readTooltip: "Leer la última respuesta de Copilot en voz alta",
  stopRead: "$(stop) Parar lectura",
  stopReadTooltip: "Detener la lectura",
  preparing: "Preparando…",
  transcribing: "Transcribiendo…",
  copied: "texto copiado al portapapeles",
  noSpeech: "no se reconoció nada",
  noAnswer: "no encuentro la última respuesta. Selecciona un texto y vuelve a intentarlo.",
  installWhisper: "el modelo de dictado (unos 65 MB)",
  installNemotron: "el motor y el modelo de Nemotron (unos 750 MB)",
  installQuestion: (what) => `Faltan ${what}. ¿Descargarlos ahora?`,
  install: "Descargar",
  cancel: "Cancelar",
}

const EN: Strings = {
  dictate: "$(mic) Dictate",
  dictateTooltip: "Record and paste the transcription",
  stopDictate: "$(stop) Stop dictation",
  stopDictateTooltip: "Stop and transcribe",
  read: "$(unmute) Read",
  readTooltip: "Read the last Copilot answer aloud",
  stopRead: "$(stop) Stop reading",
  stopReadTooltip: "Stop speaking",
  preparing: "Preparing…",
  transcribing: "Transcribing…",
  copied: "text copied to the clipboard",
  noSpeech: "no speech was recognised",
  noAnswer: "I cannot find the last answer. Select some text and try again.",
  installWhisper: "the dictation model (about 65 MB)",
  installNemotron: "the Nemotron engine and model (about 750 MB)",
  installQuestion: (what) => `${what.charAt(0).toUpperCase()}${what.slice(1)} is missing. Download it now?`,
  install: "Download",
  cancel: "Cancel",
}

const STRINGS: Record<string, Strings> = { es: ES, en: EN }

let phase: Phase = "idle"
let stopRequest: (() => void) | undefined
let dictateItem: vscode.StatusBarItem
let readItem: vscode.StatusBarItem
let speaking = false
let extensionContext: vscode.ExtensionContext | undefined

export function activate(context: vscode.ExtensionContext): void {
  extensionContext = context
  const s = strings()

  dictateItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  dictateItem.command = "voiceAgent.dictate"
  setIdle(s)

  readItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99)
  readItem.command = "voiceAgent.read"
  readItem.text = s.read
  readItem.tooltip = s.readTooltip
  readItem.show()

  context.subscriptions.push(
    dictateItem,
    readItem,
    vscode.commands.registerCommand("voiceAgent.dictate", () => void toggleDictation()),
    vscode.commands.registerCommand("voiceAgent.read", () => void readAloud()),
    vscode.commands.registerCommand("voiceAgent.stop", () => void stopSpeaking()),
  )

  registerSettings(context)
}

export async function deactivate(): Promise<void> {
  stopRequest?.()
  stopRequest = undefined
}

function strings(): Strings {
  const base = (vscode.env.language || "en").split(/[-_]/)[0] ?? "en"
  return STRINGS[base] ?? EN
}

function setIdle(s: Strings): void {
  dictateItem.text = s.dictate
  dictateItem.tooltip = s.dictateTooltip
  dictateItem.backgroundColor = undefined
  dictateItem.show()
}

function setRecording(s: Strings): void {
  dictateItem.text = s.stopDictate
  dictateItem.tooltip = s.stopDictateTooltip
  dictateItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground")
}

function setBusy(label: string): void {
  dictateItem.text = `$(sync~spin) ${label}`
  dictateItem.tooltip = label
  dictateItem.backgroundColor = undefined
}

/** VS Code's language, used when the config says "auto". */
function editorLanguage(config: Config): string | undefined {
  if (config.language !== "auto") return undefined
  const base = (vscode.env.language || "").split(/[-_]/)[0]
  return base || undefined
}

async function toggleDictation(): Promise<void> {
  const s = strings()

  if (phase === "recording") {
    stopRequest?.()
    return
  }
  if (phase !== "idle") return

  const paths = appPaths()
  let config: Config
  try {
    config = await loadConfig(paths)
  } catch (error) {
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
    return
  }

  if (!(await engineReady(paths, config))) {
    const what = config.asr === "nemotron" ? s.installNemotron : s.installWhisper
    const choice = await vscode.window.showInformationMessage(
      `Voice Agent: ${s.installQuestion(what)}`,
      s.install,
      s.cancel,
    )
    if (choice !== s.install) return
  }

  phase = "preparing"
  setBusy(s.preparing)

  let releaseStop: () => void = () => {}
  const stopSignal = new Promise<void>((resolve) => {
    releaseStop = resolve
  })
  stopRequest = releaseStop

  try {
    const language = editorLanguage(config)
    const result = await dictate(
      {
        ...(language === undefined ? {} : { language }),
        // The button decides when to stop: no silence endpointing.
        silenceMs: 0,
        maxSeconds: 600,
        stopSignal,
        onRecordingStart: () => {
          phase = "recording"
          setRecording(s)
        },
        onProgress: (message) => {
          if (phase === "preparing") setBusy(message)
        },
      },
      paths,
    )

    phase = "transcribing"
    setBusy(s.transcribing)

    if (result.empty) {
      void vscode.window.showWarningMessage(`Voice Agent: ${s.noSpeech}.`)
      return
    }

    await insertText(result.text, s)
  } catch (error) {
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
  } finally {
    phase = "idle"
    stopRequest = undefined
    setIdle(s)
  }
}

async function engineReady(paths: AppPaths, config: Config): Promise<boolean> {
  if (config.asr === "nemotron") {
    return (await isNemotronInstalled(paths)) && (await isNemotronModelInstalled(paths))
  }

  const spec = modelById(config.model)
  return (
    (await exists(binaryPath(paths))) &&
    (await isFileOfSize(modelPath(paths, spec.id), spec.bytes))
  )
}

async function insertText(text: string, s: Strings): Promise<void> {
  const mode = vscode.workspace.getConfiguration("voiceAgent").get<string>("insert", "chat")

  if (mode === "editor") {
    const editor = vscode.window.activeTextEditor
    if (editor) {
      await editor.edit((builder) => builder.insert(editor.selection.active, text))
      return
    }
  }

  if (mode === "chat") {
    try {
      // Open first: focusInput alone can silently no-op when the chat view is
      // closed, and the paste then lands in the editor.
      await vscode.commands.executeCommand("workbench.action.chat.open")
      await vscode.commands.executeCommand("workbench.action.chat.focusInput")
      await vscode.env.clipboard.writeText(text)
      await vscode.commands.executeCommand("editor.action.clipboardPasteAction")
      return
    } catch {
      // Different builds: fall through to the clipboard.
    }
  }

  await vscode.env.clipboard.writeText(text)
  void vscode.window.showInformationMessage(`Voice Agent: ${s.copied}.`)
}

async function readAloud(): Promise<void> {
  const s = strings()
  if (speaking) {
    await stopSpeaking()
    return
  }

  try {
    const text = (await lastChatResponse()) ?? selectionText()
    if (!text) {
      void vscode.window.showWarningMessage(`Voice Agent: ${s.noAnswer}`)
      return
    }

    const paths = appPaths()
    const config = await loadConfig(paths)
    const language = editorLanguage(config)

    readItem.tooltip = s.preparing
    const outcome = await speakText(paths, {
      text,
      ...(language === undefined ? {} : { language }),
      onProgress: (message) => {
        readItem.tooltip = message
      },
    })

    if (outcome.hint) void vscode.window.showInformationMessage(`Voice Agent: ${outcome.hint}`)

    speaking = true
    readItem.text = s.stopRead
    readItem.tooltip = s.stopReadTooltip
    readItem.command = "voiceAgent.stop"

    void outcome.playback.exit.then(() => {
      speaking = false
      readItem.text = s.read
      readItem.tooltip = s.readTooltip
      readItem.command = "voiceAgent.read"
    })
  } catch (error) {
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
  }
}

async function stopSpeaking(): Promise<void> {
  const s = strings()
  await stopPlayback(appPaths()).catch(() => {})
  speaking = false
  readItem.text = s.read
  readItem.tooltip = s.readTooltip
  readItem.command = "voiceAgent.read"
}

/**
 * The last answer, from Copilot's own transcript.
 *
 * `workbench.action.chat.copyFinalResponse` only works when a response is
 * focused, which is why it is only the fallback.
 */
async function lastChatResponse(): Promise<string | undefined> {
  const context = extensionContext
  if (context) {
    const userDir = path.dirname(path.dirname(context.globalStorageUri.fsPath))
    const fromTranscript = await latestCopilotAnswer(userDir)
    if (fromTranscript) return fromTranscript
  }

  const copied = await copyFinalResponse()
  if (copied) return copied

  return undefined
}

async function copyFinalResponse(): Promise<string | undefined> {
  const saved = await vscode.env.clipboard.readText()

  try {
    await vscode.commands.executeCommand("workbench.action.chat.copyFinalResponse")
    const copied = await vscode.env.clipboard.readText()
    if (copied.trim() && copied !== saved) return copied
    return undefined
  } catch {
    return undefined
  } finally {
    try {
      await vscode.env.clipboard.writeText(saved)
    } catch {
      // Restoring the clipboard is best-effort.
    }
  }
}

function selectionText(): string | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.selection.isEmpty) return undefined
  return editor.document.getText(editor.selection)
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
