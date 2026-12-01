# Voice Agent (VS Code)

Two status-bar buttons backed by the local `voice-agent` core:

- **$(mic) Dictar** — records from the microphone; click again to stop and
  transcribe with whisper.cpp. The text is pasted into the Copilot chat input
  (or the editor / clipboard, see `voiceAgent.insert`).
- **$(unmute) Leer** — reads the last Copilot answer aloud with piper. If the
  answer cannot be copied, it falls back to the current selection.

Recording does not depend on silence detection: you start it and you stop it,
which is what makes it usable in a noisy room.

Requirements: the `@evious/voice-agent` package with `models download` and
`voices install` already run (the buttons reuse that cache).

Development: `npm install`, `npm run build`, then F5 in VS Code or
`npm run package` to produce a `.vsix`.
