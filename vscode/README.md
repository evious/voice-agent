# Voice Agent (VS Code)

Two status-bar buttons backed by the local `voice-agent` core:

- **Dictate** — records from the microphone; click again to stop and transcribe.
  The text is pasted into the Copilot chat input (or the editor / clipboard, see
  `voiceAgent.insert`). Recording does not depend on silence detection: you
  start it and you stop it, which is what makes it usable in a noisy room.
- **Read** — reads the last Copilot answer aloud with piper. Falls back to the
  current selection if the answer cannot be read from the transcript.

The first use asks before downloading what it needs: the dictation model
(~65 MB with whisper, ~750 MB with Nemotron) and, for read-aloud, piper plus a
voice (~90 MB). Everything is checksum-verified and resumed if interrupted.

The interface follows the editor language: Spanish and English today, English
for everything else. When `language` is `auto` in the config, the voice and the
transcription use the VS Code language instead of the operating system locale.

## Configuration

Settings: `voiceAgent.insert` (`chat`, `editor`, `clipboard`).

Everything else lives in the shared `voice-agent` config:

```bash
voice-agent config set asr nemotron   # faster, punctuation, 750 MB model
voice-agent config set voice es_MX-claude-high
voice-agent config set language es
```

## Development

```bash
npm install
npm run build      # bundles ../../src/core into out/extension.js
npm run package    # -> voice-agent-0.2.0.vsix
```

Requirements: Node 22+ in the extension host. The core (whisper.cpp, piper,
models) is downloaded on demand into the user's cache directory.
