import { randomUUID } from "node:crypto"
import { rm, stat } from "node:fs/promises"
import path from "node:path"

import * as vscode from "vscode"

import { loadConfig } from "../../src/core/config.js"
import { binaryPath, isFileOfSize, modelById, modelPath } from "../../src/core/models.js"
import { appPaths } from "../../src/core/paths.js"
import { stopPlayback } from "../../src/core/playback.js"
import { detectCaptureSource, startRecording, type Recorder, type RecordResult } from "../../src/core/record.js"
import { speakText } from "../../src/core/speech.js"
import type { AppPaths } from "../../src/core/paths.js"
import { transcribeAudio } from "../../src/core/transcribe.js"
import { latestCopilotAnswer } from "../../src/core/transcript.js"

let recorder: Recorder | undefined
let dictateItem: vscode.StatusBarItem
let readItem: vscode.StatusBarItem
let speaking = false
let extensionContext: vscode.ExtensionContext | undefined

export function activate(context: vscode.ExtensionContext): void {
  extensionContext = context

  dictateItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  dictateItem.command = "voiceAgent.dictate"
  setIdle()

  readItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99)
  readItem.command = "voiceAgent.read"
  readItem.text = "$(unmute) Leer"
  readItem.tooltip = "Read the last Copilot answer aloud (or the selection)"
  readItem.show()

  context.subscriptions.push(
    dictateItem,
    readItem,
    vscode.commands.registerCommand("voiceAgent.dictate", () => void toggleDictation()),
    vscode.commands.registerCommand("voiceAgent.read", () => void readAloud()),
    vscode.commands.registerCommand("voiceAgent.stop", () => void stopSpeaking()),
  )
}

export async function deactivate(): Promise<void> {
  recorder?.stop()
  recorder = undefined
}

function setIdle(): void {
  dictateItem.text = "$(mic) Dictar"
  dictateItem.tooltip = "Record and insert the transcription"
  dictateItem.backgroundColor = undefined
  dictateItem.show()
}

function setRecording(): void {
  dictateItem.text = "$(stop) Parar dictado"
  dictateItem.tooltip = "Stop and transcribe"
  dictateItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground")
}

function setBusy(label: string): void {
  dictateItem.text = `$(sync~spin) ${label}`
  dictateItem.tooltip = label
  dictateItem.backgroundColor = undefined
}

async function toggleDictation(): Promise<void> {
  if (recorder) {
    // The done handler does the transcription.
    recorder.stop()
    return
  }

  try {
    const paths = appPaths()
    const config = await loadConfig(paths)
    const spec = modelById(config.model)

    if (!(await exists(binaryPath(paths)))) {
      await offerInstall("whisper.cpp is not installed", `node "${cliPath()}" models download`)
      return
    }
    if (!(await isFileOfSize(modelPath(paths, spec.id), spec.bytes))) {
      await offerInstall(`Model ${spec.id} is not downloaded`, `node "${cliPath()}" models download ${spec.id}`)
      return
    }

    const source = await detectCaptureSource()
    const outFile = path.join(paths.tempDir, `dictation-${randomUUID()}.wav`)

    setBusy("Preparando micro")
    const rec = startRecording({
      outFile,
      // The button decides when to stop; no silence detection.
      silenceMs: 0,
      maxSeconds: Math.max(300, config.maxSeconds),
      backend: source.backend,
      device: source.device,
      onStarted: () => setRecording(),
    })

    recorder = rec
    void rec.done
      .then(async (result) => await finishRecording(rec, result, paths, config.language, spec.id))
      .catch((error: unknown) => {
        if (recorder === rec) recorder = undefined
        setIdle()
        void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
      })
  } catch (error) {
    recorder = undefined
    setIdle()
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
  }
}

async function finishRecording(
  rec: Recorder,
  result: RecordResult,
  paths: AppPaths,
  language: string,
  modelId: string,
): Promise<void> {
  if (recorder !== rec) return
  recorder = undefined
  setBusy("Transcribiendo")

  try {
    const transcription = await transcribeAudio({
      audio: result.file,
      model: modelPath(paths, modelId),
      binary: binaryPath(paths),
      language,
    })

    if (!transcription.text) {
      void vscode.window.showWarningMessage("Voice Agent: no se reconoció nada.")
      return
    }

    await insertText(transcription.text)
  } catch (error) {
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
  } finally {
    await rm(result.file, { force: true }).catch(() => {})
    setIdle()
  }
}

async function insertText(text: string): Promise<void> {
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
      await vscode.env.clipboard.writeText(text)
      await vscode.commands.executeCommand("workbench.action.chat.focusInput")
      await vscode.commands.executeCommand("editor.action.clipboardPasteAction")
      return
    } catch {
      // Older or different builds: fall through to the clipboard.
    }
  }

  await vscode.env.clipboard.writeText(text)
  void vscode.window.showInformationMessage("Voice Agent: texto copiado al portapapeles.")
}

async function readAloud(): Promise<void> {
  if (speaking) {
    await stopSpeaking()
    return
  }

  try {
    const text = (await lastChatResponse()) ?? selectionText()
    if (!text) {
      void vscode.window.showWarningMessage(
        "Voice Agent: no encuentro la última respuesta. Selecciona un texto y vuelve a intentarlo.",
      )
      return
    }

    const paths = appPaths()
    readItem.tooltip = "Preparing the voice"
    const outcome = await speakText(paths, {
      text,
      onProgress: (message) => {
        readItem.tooltip = message
      },
    })

    if (outcome.hint) void vscode.window.showInformationMessage(`Voice Agent: ${outcome.hint}`)

    speaking = true
    readItem.text = "$(stop) Parar lectura"
    readItem.command = "voiceAgent.stop"
    readItem.show()

    void outcome.playback.exit.then(() => {
      speaking = false
      readItem.text = "$(unmute) Leer"
      readItem.command = "voiceAgent.read"
    })
  } catch (error) {
    void vscode.window.showErrorMessage(`Voice Agent: ${messageOf(error)}`)
  }
}

async function stopSpeaking(): Promise<void> {
  await stopPlayback(appPaths()).catch(() => {})
  speaking = false
  readItem.text = "$(unmute) Leer"
  readItem.command = "voiceAgent.read"
}

/**
 * The last answer, from Copilot's own transcript.
 *
 * `workbench.action.chat.copyFinalResponse` only works when a response is
 * focused, which is why the first version failed. Copilot writes every turn to
 * `<User>/workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/*.jsonl`, so
 * the newest one is read directly; the command and the selection remain as
 * fallbacks because the format is internal.
 */
async function lastChatResponse(): Promise<string | undefined> {
  const context = extensionContext
  if (context) {
    // .../User/globalStorage/evious.voice-agent -> .../User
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

async function offerInstall(message: string, command: string): Promise<void> {
  const action = await vscode.window.showErrorMessage(`Voice Agent: ${message}.`, "Copiar comando")
  if (action) await vscode.env.clipboard.writeText(command)
}

function cliPath(): string {
  // Development layout: <repo>/vscode/out/extension.js -> <repo>/dist/cli.js
  return path.join(__dirname, "..", "..", "dist", "cli.js")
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
