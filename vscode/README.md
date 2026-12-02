# Voice Agent Local

Dictate into the Copilot chat and read answers aloud — locally, on your machine.

Two buttons in the status bar, no cloud in the middle:

- **Dictate** — click, speak, click again. The transcription is pasted into the
  Copilot chat input (or the editor / clipboard, your choice). There is no
  silence detection: you decide when it ends, which is the only thing that
  works in a noisy room.
- **Read** — reads the last answer aloud with a neural local voice: from
  GitHub Copilot or OpenAI Codex, whichever you used last. Falls back to the
  current selection if nothing is found.
- **Settings** (gear) — a panel with two tabs: the shared configuration
  (language, engine, voice, rate, dictation engine, model, silence, insert) and
  the status of the installed engines.

## How it works

- **Dictation**: [whisper.cpp](https://github.com/ggerganov/whisper.cpp) by
  default, or NVIDIA **Nemotron 3.5 ASR 0.6B** (faster, adds punctuation and
  capitalization). Both run locally on the CPU.
- **Read aloud**: [piper](https://github.com/rhasspy/piper) neural voices,
  fully offline.
- The first use asks before downloading what it needs: ~65 MB for whisper or
  ~750 MB for Nemotron, ~90 MB for piper plus a voice. Everything is verified
  against a pinned SHA-256 and resumes if the connection drops.
- Configuration is shared with the `@evious/voice-agent` CLI and its MCP
  server, so the buttons, the terminal and your agents all use the same
  settings.

## Requirements

- VS Code 1.90 or newer.
- Windows, Linux or WSL. On Linux, `ffmpeg` and `espeak-ng` are needed for the
  system fallback voice; the extension tells you if something is missing.
- Node 22+ in the extension host (bundled with recent VS Code).

## Privacy

- Audio never leaves your computer. Transcription is local.
- The only network access is downloading engines and models: GitHub releases
  and Hugging Face, over HTTPS, with checksums.
- No telemetry, no accounts, no analytics.
- The extension does not record anything unless you press Dictate.

## Settings

| Setting | Values | Default |
| --- | --- | --- |
| `voiceAgent.insert` | `chat`, `editor`, `clipboard` | `chat` |
| `voiceAgent.agent` | `auto`, `copilot`, `codex` | `auto` |

With Codex, the Read button reads the last Codex answer. Dictation goes to the
clipboard because Codex offers no API to prefill its chat; the reliable path
there is to let Codex call the `voice_dictate` MCP tool.

Everything else lives in the shared config, editable from the panel:
language, speech engine, voice, rate, skip code blocks, dictation engine,
model, silence, maximum length and clipboard copy.

## Commands

- **Voice Agent: Dictate** — start/stop recording.
- **Voice Agent: Read last answer aloud** — speak the last Copilot answer.
- **Voice Agent: Stop speaking**.
- **Voice Agent: Settings**.

## Related

- CLI and MCP server: [`@evious/voice-agent`](https://www.npmjs.com/package/@evious/voice-agent)
- Source, issues and docs: [github.com/evious/voice-agent](https://github.com/evious/voice-agent)

MIT licensed.
