import os from "node:os"
import path from "node:path"
import { mkdir } from "node:fs/promises"

const APP_NAME = "voice-agent"

export interface AppPaths {
  /** Where config.json lives. */
  configDir: string
  configFile: string
  /** Downloaded binaries and models. */
  cacheDir: string
  modelsDir: string
  /** Short-lived state: pidfiles, locks. */
  runtimeDir: string
  tempDir: string
}

function join(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === "win32" ? path.win32.join(...parts) : path.posix.join(...parts)
}

/** XDG variables must be absolute; anything else is ignored (per XDG spec). */
function absoluteOr(value: string | undefined, fallback: string, platform: NodeJS.Platform): string {
  const trimmed = value?.trim()
  const isAbsolute = platform === "win32" ? path.win32.isAbsolute : path.posix.isAbsolute
  return trimmed && isAbsolute(trimmed) ? trimmed : fallback
}

/**
 * Resolve per-user directories for the current (or a simulated) platform.
 *
 * Pure by design: tests pass env/platform/homedir instead of mutating globals.
 * `VOICE_AGENT_HOME` overrides everything with a single base directory, which
 * is what the test suite and CI sandboxes use.
 */
export function appPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homedir: string = os.homedir(),
  tmpdir: string = os.tmpdir(),
): AppPaths {
  const override = env.VOICE_AGENT_HOME?.trim()
  // Resolve with the target platform's rules, not the host's: a POSIX path
  // tested on a Windows host must stay "/tmp/..." (and vice versa).
  const resolve = platform === "win32" ? path.win32.resolve : path.posix.resolve
  const base = override ? resolve(override) : undefined

  let configDir: string
  let cacheDir: string
  let runtimeDir: string

  if (base) {
    configDir = base
    cacheDir = join(platform, base, "cache")
    runtimeDir = join(platform, base, "run")
  } else if (platform === "win32") {
    const appData = env.APPDATA ?? join(platform, homedir, "AppData", "Roaming")
    const localAppData = env.LOCALAPPDATA ?? join(platform, homedir, "AppData", "Local")
    configDir = join(platform, appData, APP_NAME)
    cacheDir = join(platform, localAppData, APP_NAME)
    runtimeDir = join(platform, localAppData, APP_NAME, "run")
  } else if (platform === "darwin") {
    configDir = join(platform, homedir, "Library", "Application Support", APP_NAME)
    cacheDir = join(platform, homedir, "Library", "Caches", APP_NAME)
    runtimeDir = join(platform, tmpdir, APP_NAME)
  } else {
    configDir = join(platform, absoluteOr(env.XDG_CONFIG_HOME, join(platform, homedir, ".config"), platform), APP_NAME)
    cacheDir = join(platform, absoluteOr(env.XDG_CACHE_HOME, join(platform, homedir, ".cache"), platform), APP_NAME)
    runtimeDir = join(platform, absoluteOr(env.XDG_RUNTIME_DIR, tmpdir, platform), APP_NAME)
  }

  return {
    configDir,
    configFile: join(platform, configDir, "config.json"),
    cacheDir,
    modelsDir: join(platform, cacheDir, "models"),
    runtimeDir,
    tempDir: join(platform, cacheDir, "tmp"),
  }
}

export async function ensureDir(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  return dir
}

/** Create config, cache, models and runtime directories. Idempotent. */
export async function ensureAppDirs(paths: AppPaths): Promise<AppPaths> {
  await Promise.all([
    ensureDir(paths.configDir),
    ensureDir(paths.cacheDir),
    ensureDir(paths.modelsDir),
    ensureDir(paths.runtimeDir),
    ensureDir(paths.tempDir),
  ])
  return paths
}
