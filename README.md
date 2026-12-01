# voice-agent

Local voice dictation and read-aloud for AI coding agents.

One core, exposed twice: a **CLI** and an **MCP server**. Thin skills tell
Claude Code, Cursor and GitHub Copilot when to call them.

- **Local by default**: whisper.cpp for dictation, system voices for speech.
- **No cloud**: Edge TTS exists as an explicit opt-in engine, never a default.
- **No Electron, no editor plugin**: a small Node package plus process adapters.

## Status

Early development. Milestone M0 (scaffold) is done; M1-M4 add speech,
dictation and the MCP server.

| Milestone | Scope | State |
| --- | --- | --- |
| M0 | Scaffold, core primitives, CI | done |
| M1 | `speak` / `stop` / `voices` / `doctor` | next |
| M2 | `dictate` on Linux (whisper.cpp) | planned |
| M3 | Windows capture and TTS parity | planned |
| M4 | MCP server (`dictate`, `speak`, `stop`, `doctor`) | planned |
| M5 | `setup` + skills for Claude Code, Cursor, Copilot | planned |
| M6 | npm release | planned |

What works today:

```bash
npm run build
node dist/cli.js doctor
node dist/cli.js doctor --json
```

## Requirements

- Node.js 22 or newer.
- Linux: `ffmpeg` and either `espeak-ng` or `spd-say` for local speech.
- Windows 11: `ffmpeg` on `PATH`; PowerShell is included.

`voice-agent doctor` reports what is missing and how to install it.

## Design notes

- Every subprocess runs through `core/exec.ts` with `shell: false` and an
  argument array. User profiles contain spaces, paths contain backslashes and
  Spanish text contains non-ASCII characters; arrays avoid all quoting bugs.
- Windows PowerShell output is CP850 unless forced to UTF-8, and scripts must
  be written as UTF-8 **with BOM**. The Windows adapters handle both.
- Paths follow the platform conventions (`XDG_*` on Linux, `%APPDATA%` /
  `%LOCALAPPDATA%` on Windows). `VOICE_AGENT_HOME` overrides everything, which
  is what the tests use as a sandbox.

## Development

```bash
npm install
npm run typecheck
npm run test
npm run build
node dist/cli.js doctor
```

CI runs the same steps on Ubuntu and Windows with Node 22 and 24.

## License

MIT
