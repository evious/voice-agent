import { randomBytes } from "node:crypto"
import { stat } from "node:fs/promises"

import * as vscode from "vscode"

import { ConfigSchema, DEFAULT_CONFIG, loadConfig, saveConfig, type Config } from "../../src/core/config.js"
import { binaryPath, isFileOfSize, MODELS, modelPath, ensureBinary, ensureModel } from "../../src/core/models.js"
import {
  ensureNemotronBinary,
  ensureNemotronModel,
  isNemotronInstalled,
  isNemotronModelInstalled,
} from "../../src/core/nemotron.js"
import { appPaths, ensureAppDirs } from "../../src/core/paths.js"
import { PIPER_VOICES, ensurePiper, ensurePiperVoice, installedPiperVoices } from "../../src/core/piper.js"
import { speakText } from "../../src/core/speech.js"
import { loadPlatformAdapter } from "../../src/core/tts.js"
import type { Voice } from "../../src/core/types.js"

interface PanelState {
  config: Config
  /** Destination for dictated text; a VS Code setting, not part of config.json. */
  insertTarget: string
  paths: { config: string; cache: string }
  engines: {
    whisper: boolean
    nemotron: boolean
    nemotronModel: boolean
    piper: boolean
  }
  models: Array<{ id: string; installed: boolean; label: string }>
  voices: Voice[]
  strings: Record<string, string>
}

const LABELS = {
  es: {
    title: "Voice Agent",
    settings: "Ajustes",
    status: "Estado",
    language: "Idioma",
    engine: "Motor de voz",
    voice: "Voz",
    rate: "Velocidad",
    skipCode: "Saltar bloques de código",
    asr: "Motor de dictado",
    model: "Modelo de dictado",
    silenceMs: "Silencio para cortar (0 = manual)",
    maxSeconds: "Duración máxima",
    insert: "Insertar en",
    copy: "Copiar al portapapeles",
    save: "Guardar",
    reload: "Recargar",
    test: "Probar voz",
    install: "Instalar lo que falte",
    openConfig: "Abrir config.json",
    saved: "Guardado",
    testHint: "Hablando con la configuración actual…",
    whisper: "whisper (descarga pequeña)",
    nemotron: "nemotron (750 MB, puntuación nativa)",
    piper: "piper (neural, local)",
    system: "voz del sistema",
    auto: "auto (piper si está instalado)",
    installed: "instalado",
    missing: "no descargado",
  },
  en: {
    title: "Voice Agent",
    settings: "Settings",
    status: "Status",
    language: "Language",
    engine: "Speech engine",
    voice: "Voice",
    rate: "Rate",
    skipCode: "Skip code blocks",
    asr: "Dictation engine",
    model: "Dictation model",
    silenceMs: "Silence to stop (0 = manual)",
    maxSeconds: "Maximum length",
    insert: "Insert into",
    copy: "Copy to clipboard",
    save: "Save",
    reload: "Reload",
    test: "Test voice",
    install: "Install missing",
    openConfig: "Open config.json",
    saved: "Saved",
    testHint: "Speaking with the current settings…",
    whisper: "whisper (small download)",
    nemotron: "nemotron (750 MB, native punctuation)",
    piper: "piper (neural, local)",
    system: "system voice",
    auto: "auto (piper when installed)",
    installed: "installed",
    missing: "not downloaded",
  },
}

function labels(): Record<string, string> {
  const base = (vscode.env.language || "en").split(/[-_]/)[0] ?? "en"
  return base === "es" ? LABELS.es : LABELS.en
}

async function collectState(paths: ReturnType<typeof appPaths>): Promise<PanelState> {
  const config = await loadConfig(paths)
  const insertTarget = vscode.workspace.getConfiguration("voiceAgent").get<string>("insert", "chat")

  let whisper = false
  try {
    whisper = await exists(binaryPath(paths))
  } catch {
    whisper = false
  }

  const models = await Promise.all(
    MODELS.map(async (model) => ({
      id: model.id,
      label: model.label,
      installed: await isFileOfSize(modelPath(paths, model.id), model.bytes),
    })),
  )

  const installedPiper = new Set((await installedPiperVoices(paths)).map((voice) => voice.id))
  const voices: Voice[] = PIPER_VOICES.map((voice) => ({
    id: voice.id,
    name: `${voice.name}${installedPiper.has(voice.id) ? "" : " — not downloaded"}`,
    language: voice.language,
    engine: "piper",
  }))

  try {
    const adapter = await loadPlatformAdapter(paths)
    const system = await adapter.speech.listVoices()
    voices.push(...system.slice(0, 12))
  } catch {
    // No system engine on this machine; piper entries are enough.
  }

  return {
    config,
    insertTarget,
    paths: { config: paths.configFile, cache: paths.cacheDir },
    engines: {
      whisper,
      nemotron: (await isNemotronInstalled(paths)) && (await isNemotronModelInstalled(paths)),
      nemotronModel: await isNemotronModelInstalled(paths),
      piper: installedPiper.size > 0,
    },
    models,
    voices,
    strings: labels(),
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function renderHtml(webview: vscode.Webview, state: PanelState): string {
  const nonce = randomBytes(16).toString("hex")
  const raw = JSON.stringify(state).replace(/</g, "\\u003c")
  const t = state.strings
  const options = (values: Array<[string, string]>, selected: string): string =>
    values
      .map(
        ([value, label]) =>
          `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`,
      )
      .join("")

  const nemotronModelText = state.engines.nemotronModel
    ? `nemotron 3.5 ASR 0.6B Q8_0 — ${t.installed}`
    : `nemotron 3.5 ASR 0.6B Q8_0 — ${t.missing}`

  return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 16px 20px; }
  h1 { font-size: 1.3em; margin: 0 0 12px; }
  .tabs { display: flex; gap: 8px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 16px; }
  .tabs button { background: none; border: none; color: var(--vscode-foreground); padding: 8px 12px; cursor: pointer; opacity: .7; }
  .tabs button.active { opacity: 1; border-bottom: 2px solid var(--vscode-focusBorder); }
  .row { display: grid; grid-template-columns: 220px 1fr; gap: 12px; align-items: center; margin: 10px 0; }
  .row label { opacity: .85; }
  input[type=number], input[type=text], select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 5px; width: 100%; max-width: 420px; }
  input[type=checkbox] { width: auto; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 18px; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 14px; cursor: pointer; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 6px 14px; cursor: pointer; }
  .hint { opacity: .7; font-size: .9em; margin-top: 6px; }
  .status { font-family: var(--vscode-editor-font-family); font-size: .92em; }
  .ok { color: var(--vscode-testing-iconPassed); }
  .bad { color: var(--vscode-testing-iconFailed); }
  .hidden { display: none; }
  code { background: var(--vscode-textCodeBlock-background); padding: 1px 4px; }
</style>
</head>
<body>
<h1>${escapeHtml(t.title ?? "Voice Agent")}</h1>
<div class="tabs">
  <button id="tab-settings" class="active">${escapeHtml(t.settings ?? "")}</button>
  <button id="tab-status">${escapeHtml(t.status ?? "")}</button>
</div>

<div id="pane-settings">
  <div class="row"><label>${escapeHtml(t.language ?? "")}</label>
    <select id="language">
      ${options([["auto", "auto"], ["es", "es"], ["en", "en"], ["pt", "pt"], ["fr", "fr"], ["de", "de"], ["it", "it"]], state.config.language)}
    </select>
  </div>
  <div class="row"><label>${escapeHtml(t.engine ?? "")}</label>
    <select id="engine">
      ${options([["auto", t.auto ?? "auto"], ["piper", t.piper ?? "piper"], ["system", t.system ?? "system"]], state.config.engine)}
    </select>
  </div>
  <div class="row"><label>${escapeHtml(t.voice ?? "")}</label>
    <select id="voice">
      ${options([["", "(default)"] as [string, string], ...state.voices.map((voice) => [voice.id, `${voice.name} (${voice.language})`] as [string, string])], state.config.voice ?? "")}
    </select>
  </div>
  <div class="row"><label>${escapeHtml(t.rate ?? "")}</label>
    <input id="rate" type="number" min="0.5" max="2" step="0.1" value="${state.config.rate}">
  </div>
  <div class="row"><label>${escapeHtml(t.skipCode ?? "")}</label>
    <input id="skipCode" type="checkbox"${state.config.skipCode ? " checked" : ""}>
  </div>
  <div class="row"><label>${escapeHtml(t.asr ?? "")}</label>
    <select id="asr">
      ${options([["whisper", t.whisper ?? "whisper"], ["nemotron", t.nemotron ?? "nemotron"]], state.config.asr)}
    </select>
  </div>
  <div class="row" id="row-model-whisper"><label>${escapeHtml(t.model ?? "")}</label>
    <select id="model">
      ${options(state.models.map((model) => [model.id, `${model.id}${model.installed ? " ✓" : ""}`]), state.config.model)}
    </select>
  </div>
  <div class="row hidden" id="row-model-nemotron"><label>${escapeHtml(t.model ?? "")}</label>
    <span>${escapeHtml(nemotronModelText)}</span>
  </div>
  <div class="row"><label>${escapeHtml(t.silenceMs ?? "")}</label>
    <input id="silenceMs" type="number" min="0" max="5000" step="100" value="${state.config.silenceMs}">
  </div>
  <div class="row"><label>${escapeHtml(t.maxSeconds ?? "")}</label>
    <input id="maxSeconds" type="number" min="5" max="300" step="5" value="${state.config.maxSeconds}">
  </div>
  <div class="row"><label>${escapeHtml(t.insert ?? "")}</label>
    <select id="insertTarget">
      ${options([["chat", "chat"], ["editor", "editor"], ["clipboard", "clipboard"]], state.insertTarget)}
    </select>
  </div>
  <div class="row"><label>${escapeHtml(t.copy ?? "")}</label>
    <input id="copy" type="checkbox"${state.config.insert === "copy" ? " checked" : ""}>
  </div>

  <div class="actions">
    <button id="save" class="primary">${escapeHtml(t.save ?? "")}</button>
    <button id="reload" class="secondary">${escapeHtml(t.reload ?? "")}</button>
    <button id="test" class="secondary">${escapeHtml(t.test ?? "")}</button>
    <button id="install" class="secondary">${escapeHtml(t.install ?? "")}</button>
    <button id="openConfig" class="secondary">${escapeHtml(t.openConfig ?? "")}</button>
  </div>
  <div id="message" class="hint"></div>
</div>

<div id="pane-status" class="hidden status">
  <p><strong>whisper.cpp:</strong> <span class="${state.engines.whisper ? "ok" : "bad"}">${state.engines.whisper ? "ok" : "missing"}</span></p>
  <p><strong>Nemotron:</strong> <span class="${state.engines.nemotron ? "ok" : "bad"}">${state.engines.nemotron ? "ok" : "missing"}</span></p>
  <p><strong>piper:</strong> <span class="${state.engines.piper ? "ok" : "bad"}">${state.engines.piper ? "ok" : "missing"}</span></p>
  <p><strong>config:</strong> <code>${escapeHtml(state.paths.config)}</code></p>
  <p><strong>cache:</strong> <code>${escapeHtml(state.paths.cache)}</code></p>
  <p><strong>models:</strong> ${state.models.map((model) => `${model.id}${model.installed ? " ✓" : " ✗"}`).join(", ")}</p>
</div>

<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);

$("tab-settings").addEventListener("click", () => selectTab(true));
$("tab-status").addEventListener("click", () => selectTab(false));

function selectTab(settings) {
  $("pane-settings").classList.toggle("hidden", !settings);
  $("pane-status").classList.toggle("hidden", settings);
  $("tab-settings").classList.toggle("active", settings);
  $("tab-status").classList.toggle("active", !settings);
}

function syncModelRow() {
  const nemotron = $("asr").value === "nemotron";
  $("row-model-whisper").classList.toggle("hidden", nemotron);
  $("row-model-nemotron").classList.toggle("hidden", !nemotron);
}
$("asr").addEventListener("change", syncModelRow);
syncModelRow();

function form() {
  return {
    config: {
      language: $("language").value,
      engine: $("engine").value,
      voice: $("voice").value || null,
      rate: Number($("rate").value),
      skipCode: $("skipCode").checked,
      asr: $("asr").value,
      model: $("model").value,
      silenceMs: Number($("silenceMs").value),
      maxSeconds: Number($("maxSeconds").value),
      insert: $("copy").checked ? "copy" : "none",
    },
    insertTarget: $("insertTarget").value,
  };
}

$("save").addEventListener("click", () => vscode.postMessage({ type: "save", ...form() }));
$("install").addEventListener("click", () => vscode.postMessage({ type: "install", ...form() }));
$("reload").addEventListener("click", () => vscode.postMessage({ type: "reload" }));
$("test").addEventListener("click", () => vscode.postMessage({ type: "test" }));
$("openConfig").addEventListener("click", () => vscode.postMessage({ type: "openConfig" }));

window.addEventListener("message", (event) => {
  const message = event.data;
  if (message.type === "message") $("message").textContent = message.text;
});
</script>
</body>
</html>`
}

export function registerSettings(context: vscode.ExtensionContext): void {
  let panel: vscode.WebviewPanel | undefined

  const render = async (paths: ReturnType<typeof appPaths>): Promise<void> => {
    if (!panel) return
    panel.webview.html = renderHtml(panel.webview, await collectState(paths))
  }

  const show = async (): Promise<void> => {
    const paths = await ensureAppDirs(appPaths())

    if (panel) {
      panel.reveal()
      await render(paths)
      return
    }

    panel = vscode.window.createWebviewPanel("voiceAgent.settings", "Voice Agent", vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
    })
    await render(paths)

    panel.onDidDispose(() => {
      panel = undefined
    })

    panel.webview.onDidReceiveMessage(async (message: unknown) => {
      const payload = message as { type?: string; config?: unknown; insertTarget?: unknown }
      try {
        if (payload.type === "save" || payload.type === "install") {
          const next = ConfigSchema.parse({ ...DEFAULT_CONFIG, ...(payload.config as object) })

          if (typeof payload.insertTarget === "string") {
            await updateInsertTarget(payload.insertTarget)
          }

          await saveConfig(paths, next)

          if (payload.type === "save") {
            panel?.webview.postMessage({ type: "message", text: `${labels().saved} ✓` })
            await render(paths)
            return
          }

          await installMissing(paths, panel, next)
          await render(paths)
          return
        }

        if (payload.type === "reload") {
          await render(paths)
          return
        }

        if (payload.type === "openConfig") {
          await vscode.window.showTextDocument(vscode.Uri.file(paths.configFile))
          return
        }

        if (payload.type === "test") {
          const config = await loadConfig(paths)
          panel?.webview.postMessage({ type: "message", text: labels().testHint ?? "" })
          const sample =
            config.language === "es" ? "Hola, esta es la voz configurada." : "Hello, this is the configured voice."
          await speakText(paths, { text: sample })
          return
        }
      } catch (error) {
        panel?.webview.postMessage({ type: "message", text: `⚠ ${messageOf(error)}` })
      }
    })
  }

  context.subscriptions.push(vscode.commands.registerCommand("voiceAgent.settings", () => void show()))

  const gear = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98)
  gear.text = "$(settings-gear)"
  gear.tooltip = "Voice Agent settings"
  gear.command = "voiceAgent.settings"
  gear.show()
  context.subscriptions.push(gear)
}

async function installMissing(  paths: ReturnType<typeof appPaths>,
  panel: vscode.WebviewPanel | undefined,
  config: Config,
): Promise<void> {
  const report = (text: string): void => {
    panel?.webview.postMessage({ type: "message", text })
  }

  if (config.asr === "nemotron") {
    report("Installing Nemotron…")
    await ensureNemotronBinary(paths, { onProgress: report })
    await ensureNemotronModel(paths, { onProgress: report })
  } else {
    report("Installing whisper.cpp…")
    await ensureBinary(paths, { onProgress: report })
    await ensureModel(paths, config.model, { onProgress: report })
  }

  const piper = await installedPiperVoices(paths)
  if (piper.length === 0) {
    report("Installing piper…")
    await ensurePiper(paths, { onProgress: report })
    const language = config.language === "auto" ? (vscode.env.language.split(/[-_]/)[0] ?? "en") : config.language
    const candidate = language === "es" ? "es_ES-davefx-medium" : "en_US-lessac-medium"
    await ensurePiperVoice(paths, candidate, { onProgress: report })
  }

  report("done ✓")
}

/**
 * Write `voiceAgent.insert` where it actually takes effect.
 *
 * Writing to Global while a workspace `settings.json` overrides the value makes
 * the panel look like it ignores the change: it saves, re-reads the effective
 * value and shows the old one again.
 */
async function updateInsertTarget(value: string): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("voiceAgent")
  const inspected = configuration.inspect<string>("insert")

  const target =
    inspected?.workspaceFolderValue !== undefined
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : inspected?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global

  await configuration.update("insert", value, target)
}

async function exists(file: string): Promise<boolean> {  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
