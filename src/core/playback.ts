import { randomUUID } from "node:crypto"
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"

import { isPidAlive, killPid, spawnBackground } from "./exec.js"
import { ensureDir, type AppPaths } from "./paths.js"
import type { PlayerCommand } from "./types.js"

export interface PlaybackRecord {
  pid: number
  startedAt: string
  file: string
  player: string
  engine: string
  voice: string | null
}

export interface StartPlaybackMeta {
  file: string
  engine: string
  voice: string | null
}

const RECORD_NAME = "playback.json"
const CLEANUP_MAX_AGE_MS = 15 * 60 * 1000

export function playbackRecordFile(paths: AppPaths): string {
  return path.join(paths.runtimeDir, RECORD_NAME)
}

async function readRecord(paths: AppPaths): Promise<PlaybackRecord | null> {
  let raw: string
  try {
    raw = await readFile(playbackRecordFile(paths), "utf8")
  } catch {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return null
    const record = parsed as Partial<PlaybackRecord>
    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return null
    if (typeof record.file !== "string") return null
    return {
      pid: record.pid,
      startedAt: typeof record.startedAt === "string" ? record.startedAt : new Date(0).toISOString(),
      file: record.file,
      player: typeof record.player === "string" ? record.player : "unknown",
      engine: typeof record.engine === "string" ? record.engine : "system",
      voice: typeof record.voice === "string" ? record.voice : null,
    }
  } catch {
    return null
  }
}

async function clearRecord(paths: AppPaths): Promise<void> {
  await rm(playbackRecordFile(paths), { force: true }).catch(() => {})
}

/** The playback that is actually running, or null (stale records are removed). */
export async function currentPlayback(paths: AppPaths): Promise<PlaybackRecord | null> {
  const record = await readRecord(paths)
  if (!record) return null
  if (await isPidAlive(record.pid)) return record
  await clearRecord(paths)
  return null
}

export interface Playback {
  record: PlaybackRecord
  /** Resolves when the player exits on its own. */
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

/**
 * Start a detached player and record its pid so `voice-agent stop` can find it
 * from another process (CLI or a later MCP call).
 */
export async function startPlayback(
  paths: AppPaths,
  player: PlayerCommand,
  meta: StartPlaybackMeta,
): Promise<Playback> {
  // One voice at a time: a new utterance replaces the previous one.
  await stopPlayback(paths)
  await ensureDir(paths.runtimeDir)

  const handle = spawnBackground(player.command, player.args)
  const record: PlaybackRecord = {
    pid: handle.pid,
    startedAt: new Date().toISOString(),
    file: meta.file,
    player: player.command,
    engine: meta.engine,
    voice: meta.voice,
  }

  const target = playbackRecordFile(paths)
  const temp = `${target}.tmp-${process.pid}`
  await writeFile(temp, `${JSON.stringify(record)}\n`, "utf8")
  await rename(temp, target)

  return { record, exit: handle.exit }
}

/** Stop the active playback. Idempotent: false when nothing was playing. */
export async function stopPlayback(
  paths: AppPaths,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const record = await readRecord(paths)
  if (!record) {
    await clearRecord(paths)
    return false
  }

  const deadline = Date.now() + (options.timeoutMs ?? 2_000)
  await killPid(record.pid, "SIGTERM")

  while (Date.now() < deadline) {
    if (!(await isPidAlive(record.pid))) break
    await sleep(50)
  }

  if (await isPidAlive(record.pid)) await killPid(record.pid, "SIGKILL")

  await clearRecord(paths)
  await rm(record.file, { force: true }).catch(() => {})
  return true
}

/** Wait until a detached player exits (CLI --wait, tests). */
export async function waitForPlayback(
  paths: AppPaths,
  record: PlaybackRecord,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<boolean> {
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60 * 1000)
  const pollMs = options.pollMs ?? 50

  while (Date.now() < deadline) {
    if (!(await isPidAlive(record.pid))) {
      await clearRecord(paths)
      await rm(record.file, { force: true }).catch(() => {})
      return true
    }
    await sleep(pollMs)
  }

  return false
}

/**
 * Wait for the in-process handle instead of polling the pid: this is how
 * `speak --wait` can tell the difference between "finished" and "no audio
 * device", which a detached pid alone cannot.
 */
export async function waitForExit(
  playback: Playback,
  options: { timeoutMs?: number } = {},
): Promise<{ code: number | null; signal: NodeJS.Signals | null } | "timeout"> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), options.timeoutMs ?? 10 * 60 * 1000)
  })

  try {
    return await Promise.race([playback.exit, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Remove the record and the wav once the player has exited. */
export async function clearFinishedPlayback(
  paths: AppPaths,
  record: PlaybackRecord,
): Promise<void> {
  const current = await readRecord(paths)
  if (current && current.pid !== record.pid) return
  await clearRecord(paths)
  await rm(record.file, { force: true }).catch(() => {})
}

export interface CleanupOptions {
  /** Only remove files older than this. Defaults to 15 minutes. */
  maxAgeMs?: number
  /** Never remove this file (the utterance currently playing). */
  protect?: string | undefined
}

/**
 * Remove old WAV files. Detached players cannot clean up after themselves, so
 * every command that touches playback sweeps the temp directory first.
 */
export async function cleanupTempFiles(
  paths: AppPaths,
  options: CleanupOptions = {},
): Promise<number> {
  let entries: string[]
  try {
    entries = await readdir(paths.tempDir)
  } catch {
    return 0
  }

  const maxAgeMs = options.maxAgeMs ?? CLEANUP_MAX_AGE_MS
  const now = Date.now()
  let removed = 0

  for (const entry of entries) {
    if (!entry.endsWith(".wav")) continue
    const file = path.join(paths.tempDir, entry)
    if (options.protect === file) continue
    try {
      const info = await stat(file)
      if (now - info.mtimeMs < maxAgeMs) continue
      await rm(file, { force: true })
      removed += 1
    } catch {
      // Busy or already gone: next sweep will get it.
    }
  }

  return removed
}

export function speechTempFile(paths: AppPaths): string {
  return path.join(paths.tempDir, `${randomUUID()}.wav`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
