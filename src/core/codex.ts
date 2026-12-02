import { copyFile, readdir, readFile, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * OpenAI Codex keeps its state in `~/.codex`: sessions as
 * `sessions/YYYY/MM/DD/rollout-*.jsonl` and the MCP servers in `config.toml`.
 */
export function codexHome(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = os.homedir(),
): string {
  if (platform === "win32") {
    const profile = env.USERPROFILE ?? homedir
    return path.win32.join(profile, ".codex")
  }
  return path.posix.join(homedir, ".codex")
}

export interface CodexAnswer {
  text: string
  updatedAt: number
}

/**
 * A rollout line looks like:
 *   {"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"..."}}
 * The last `task_complete` is the last answer of the session.
 */
export function parseCodexRollout(raw: string): string | undefined {
  let last: string | undefined

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const record = JSON.parse(line) as {
        type?: string
        payload?: { type?: string; last_agent_message?: unknown }
      }
      if (record.type !== "event_msg") continue
      if (record.payload?.type !== "task_complete") continue
      const message = record.payload.last_agent_message
      if (typeof message === "string" && message.trim()) last = message
    } catch {
      // A half-written line is normal while Codex is streaming.
    }
  }

  return last?.trim()
}

async function newestRollout(dir: string, depth = 0): Promise<{ file: string; mtime: number } | undefined> {
  if (depth > 5) return undefined

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return undefined
  }

  let newest: { file: string; mtime: number } | undefined

  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await newestRollout(full, depth + 1)
      if (nested && (!newest || nested.mtime > newest.mtime)) newest = nested
      continue
    }
    if (!entry.name.endsWith(".jsonl")) continue
    try {
      const info = await stat(full)
      if (!newest || info.mtimeMs > newest.mtime) newest = { file: full, mtime: info.mtimeMs }
    } catch {
      // Removed between readdir and stat.
    }
  }

  return newest
}

/** Last answer of the most recently updated Codex session. */
export async function latestCodexAnswer(
  home: string = codexHome(),
): Promise<CodexAnswer | undefined> {
  const newest = await newestRollout(path.join(home, "sessions"))
  if (!newest) return undefined

  try {
    const text = parseCodexRollout(await readFile(newest.file, "utf8"))
    return text ? { text, updatedAt: newest.mtime } : undefined
  } catch {
    return undefined
  }
}

export interface CodexMcpResult {
  path?: string
  changed: boolean
  backup?: string
}

/** Merge `[mcp_servers.voice-agent]` into config.toml without touching the rest. */
export async function ensureCodexMcpConfig(
  home: string = codexHome(),
  options: { dryRun?: boolean } = {},
): Promise<CodexMcpResult> {
  const file = path.join(home, "config.toml")

  let raw = ""
  try {
    raw = await readFile(file, "utf8")
  } catch {
    raw = ""
  }

  if (/^\s*\[mcp_servers\.voice-agent\]\s*$/m.test(raw)) {
    return { path: file, changed: false }
  }

  if (options.dryRun) return { path: file, changed: true }

  let backup: string | undefined
  if (raw.trim()) {
    backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`
    await copyFile(file, backup)
  }

  const block = [
    "",
    "[mcp_servers.voice-agent]",
    'command = "npx"',
    'args = ["-y", "--package", "@evious/voice-agent", "voice-agent-mcp"]',
    "",
  ].join("\n")

  const next = raw.trim() ? `${raw.replace(/\s*$/, "")}\n${block}` : block.trimStart()
  await writeFile(file, next, "utf8")

  return { path: file, changed: true, ...(backup === undefined ? {} : { backup }) }
}
