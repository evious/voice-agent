import { spawn, type ChildProcess } from "node:child_process"
import { VoiceError } from "./errors.js"

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024

const IS_WINDOWS = process.platform === "win32"

export interface ExecOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Kill the process tree after this long. Defaults to 30 s. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Written to stdin, which is then closed. */
  input?: string | Uint8Array
  maxOutputBytes?: number
}

export interface ExecResult {
  command: string
  args: string[]
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
}

export interface BackgroundHandle {
  pid: number
  /** Resolves when the process exits (or fails to start). */
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  stop: (signal?: NodeJS.Signals) => Promise<boolean>
}

/**
 * Run a command without a shell.
 *
 * `shell: false` is non-negotiable: Windows user profiles contain spaces
 * ("Fran Carlos"), paths contain backslashes and Spanish text contains
 * non-ASCII characters. Argument arrays avoid every quoting bug at once.
 *
 * Non-zero exit codes resolve (the caller decides what is fatal); spawn
 * failures, aborts and output overflows reject with a VoiceError.
 */
export async function exec(
  command: string,
  args: readonly string[] = [],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const startedAt = Date.now()
  const argv = [...args]
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  if (options.signal?.aborted) throw abortedError(command)

  return await new Promise<ExecResult>((resolve, reject) => {
    let settled = false
    let timedOut = false
    let bytes = 0
    let stdout = ""
    let stderr = ""

    const child = spawn(command, argv, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    })

    const cleanup = (): void => {
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
    }

    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }

    const overflow = (): void => {
      if (bytes <= maxBytes || settled) return
      terminate(child)
      finish(() =>
        reject(
          new VoiceError({
            code: "IO",
            message: `Output of \`${command}\` exceeded ${maxBytes} bytes.`,
            nextStep: "Reduce the output or raise maxOutputBytes.",
          }),
        ),
      )
    }

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      terminate(child)
    }, timeoutMs)

    const onAbort = (): void => {
      terminate(child)
      finish(() => reject(abortedError(command)))
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })

    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk
      bytes += Buffer.byteLength(chunk)
      overflow()
    })
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk
      bytes += Buffer.byteLength(chunk)
      overflow()
    })

    // EPIPE when the child ignores or closes stdin; never fatal here.
    child.stdin?.on("error", () => {})

    child.on("error", (error) => {
      finish(() =>
        reject(
          new VoiceError({
            code: "SPAWN_FAILED",
            message: `Could not run \`${command}\`: ${error.message}`,
            nextStep: `Check that \`${command}\` is installed and on PATH.`,
            cause: error,
          }),
        ),
      )
    })

    child.on("close", (code, signal) => {
      finish(() =>
        resolve({
          command,
          args: argv,
          code,
          signal,
          stdout,
          stderr,
          durationMs: Date.now() - startedAt,
          timedOut,
        }),
      )
    })

    if (options.input === undefined) child.stdin?.end()
    else child.stdin?.end(options.input)
  })
}

/** Run a command and throw a VoiceError unless it exits 0 in time. */
export async function execOrThrow(
  command: string,
  args: readonly string[] = [],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const result = await exec(command, args, options)
  if (result.timedOut) {
    throw new VoiceError({
      code: "TIMEOUT",
      message: `\`${command}\` did not finish within ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms.`,
      nextStep: "Retry, or raise timeoutMs if the machine is slow.",
      details: { command, args: [...args], stderr: result.stderr.slice(-2000) },
    })
  }
  if (result.code !== 0) {
    throw new VoiceError({
      code: "IO",
      message: `\`${command}\` exited with code ${String(result.code)}.`,
      details: { command, args: [...args], stderr: result.stderr.slice(-2000) },
    })
  }
  return result
}

/**
 * Run a command sharing the terminal (sudo prompts, package installers).
 * Resolves with the exit code.
 */
export async function execInteractive(
  command: string,
  args: readonly string[] = [],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: "inherit",
      shell: false,
      windowsHide: false,
    })

    child.on("error", (error) => {
      reject(
        new VoiceError({
          code: "SPAWN_FAILED",
          message: `Could not run \`${command}\`: ${error.message}`,
          nextStep: `Check that \`${command}\` is installed and on PATH.`,
          cause: error,
        }),
      )
    })

    child.on("close", (code) => resolve(code ?? 1))
  })
}

/** Fire-and-forget process that survives the parent (audio players). */
export function spawnBackground(
  command: string,
  args: readonly string[] = [],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): BackgroundHandle {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: "ignore",
    // On Windows, `detached` maps to DETACHED_PROCESS: without it the child
    // shares the parent's console and dies when that console closes (which is
    // exactly what happens when `speak` exits while audio is still playing).
    detached: true,
    windowsHide: true,
  })

  child.on("error", () => {})
  child.unref()

  const pid = child.pid
  if (pid === undefined) {
    throw new VoiceError({
      code: "SPAWN_FAILED",
      message: `Could not start \`${command}\`.`,
      nextStep: `Check that \`${command}\` is installed and on PATH.`,
    })
  }

  let settle: (value: { code: number | null; signal: NodeJS.Signals | null }) => void = () => {}
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    settle = resolve
  })
  child.on("close", (code, signal) => settle({ code, signal }))
  child.on("error", () => settle({ code: null, signal: null }))

  return {
    pid,
    exit,
    stop: async (signal: NodeJS.Signals = "SIGTERM") => await killPid(pid, signal),
  }
}

/** Kill a whole process tree by pid. Returns true when a signal was delivered. */
export async function killPid(pid: number, signal: NodeJS.Signals = "SIGTERM"): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false

  if (IS_WINDOWS) {
    const result = await exec("taskkill", ["/PID", String(pid), "/T", "/F"], {
      timeoutMs: 5_000,
      maxOutputBytes: 64 * 1024,
    }).catch(() => null)
    return result?.code === 0
  }

  try {
    // Negative pid targets the process group of a detached child.
    process.kill(-pid, signal)
    return true
  } catch {
    // Not a group leader: fall back to the process itself.
  }
  try {
    process.kill(pid, signal)
    return true
  } catch {
    return false
  }
}

export async function isPidAlive(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Cross-platform `which`/`where`. Never throws. */
export async function commandExists(
  command: string,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<boolean> {
  const finder = IS_WINDOWS ? "where" : "which"
  try {
    const result = await exec(finder, [command], {
      env: options.env,
      timeoutMs: options.timeoutMs ?? 5_000,
      maxOutputBytes: 64 * 1024,
    })
    return result.code === 0
  } catch {
    return false
  }
}

function terminate(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  if (pid === undefined) {
    child.kill("SIGKILL")
    return
  }
  if (IS_WINDOWS) {
    taskkill(pid)
    child.kill("SIGKILL")
    return
  }
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    child.kill("SIGKILL")
  }
}

/** Raw spawn: using exec() here would recurse on timeout. */
function taskkill(pid: number): void {
  try {
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.on("error", () => {})
    killer.unref()
  } catch {
    // Nothing else we can do.
  }
}

function abortedError(command: string): VoiceError {
  return new VoiceError({ code: "ABORTED", message: `\`${command}\` was cancelled.` })
}
