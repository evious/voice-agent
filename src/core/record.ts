import { spawn } from "node:child_process"
import { stat } from "node:fs/promises"

import { VoiceError } from "./errors.js"
import { exec } from "./exec.js"

export type RecordReason = "stopped" | "silence" | "max" | "aborted"

export interface RecordResult {
  file: string
  durationMs: number
  reason: RecordReason
  hadSpeech: boolean
}

export interface RecordOptions {
  outFile: string
  maxSeconds?: number
  /** ffmpeg input format. `pulse` and `alsa` use the default device. */
  backend?: string
  device?: string
  /**
   * Silence that ends the utterance, in milliseconds. `0` disables endpointing
   * entirely: the caller decides when to stop (push-to-talk, buttons).
   */
  silenceMs?: number
  /** Stop when nobody speaks for this long (only with endpointing). */
  noSpeechTimeoutMs?: number
  /** Called when ffmpeg has actually opened the device. */
  onStarted?: () => void
}

export interface Recorder {
  done: Promise<RecordResult>
  stop: () => void
}

const SILENCE_START = /silence_start:\s*(-?[\d.]+)/
const SILENCE_END = /silence_end:\s*(-?[\d.]+)/

export type SilenceEvent = "speech" | "silence"

/**
 * Turns `silencedetect` lines into "speech started / utterance over".
 *
 * ffmpeg reports a leading `silence_start` as soon as it has `d` seconds of
 * silence, which is why silence only ends the recording after speech was seen
 * at least once: otherwise it would cut the user off before they start talking.
 */
export class SilenceTracker {
  private spoken = false
  private silent = false

  get hasSpeech(): boolean {
    return this.spoken
  }

  /** True once any silence was reported, including the leading one. */
  get everSilent(): boolean {
    return this.silent
  }

  feed(line: string): SilenceEvent | undefined {
    if (SILENCE_END.test(line)) {
      this.spoken = true
      return "speech"
    }
    if (SILENCE_START.test(line)) {
      this.silent = true
      if (this.spoken) return "silence"
    }
    return undefined
  }
}

/**
 * Pick a capture backend that actually works.
 *
 * A probe is cheaper than a failed recording: ffmpeg exits with a clear error
 * when PulseAudio is unreachable, and the user gets `alsa` instead of a
 * "recording is silent" mystery.
 */
export async function detectCaptureBackend(
  candidates: readonly string[] = ["pulse", "alsa"],
): Promise<string> {
  const failures: string[] = []

  for (const backend of candidates) {
    const result = await exec(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-f", backend, "-i", "default", "-t", "0.2", "-f", "null", "-"],
      { timeoutMs: 10_000, maxOutputBytes: 256 * 1024 },
    )
    if (result.code === 0) return backend
    failures.push(`${backend}: ${result.stderr.trim().split(/\r?\n/).pop() ?? "failed"}`)
  }

  throw new VoiceError({
    code: "NO_MIC",
    message: "No usable microphone input was found.",
    nextStep:
      "Check that an input device exists (Settings -> Sound) and that PulseAudio/PipeWire or ALSA is running.",
    details: { attempts: failures },
  })
}

export interface CaptureSource {
  backend: string
  device: string
}

/**
 * Parse `ffmpeg -list_devices true -f dshow`.
 *
 * Windows device names are localized and unstable ("Micrófono (Realtek...)"),
 * so the `Alternative name` is preferred: it is a device path that does not
 * change with the display language. Verified against a Spanish Windows 11.
 */
export function parseDshowAudioDevices(stderr: string): Array<{ name: string; alternative?: string }> {
  const devices: Array<{ name: string; alternative?: string }> = []
  let pending: string | undefined

  for (const line of stderr.split(/\r?\n/)) {
    const audio = /"(.+?)" \(audio\)/.exec(line)
    if (audio?.[1]) {
      pending = audio[1]
      continue
    }

    const alternative = /Alternative name "([^"]+)"/.exec(line)
    if (alternative?.[1] && pending !== undefined) {
      devices.push({ name: pending, alternative: alternative[1] })
      pending = undefined
    }
  }

  return devices
}

async function detectDirectShowSource(): Promise<CaptureSource> {
  const result = await exec(
    "ffmpeg",
    ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
    { timeoutMs: 20_000, maxOutputBytes: 512 * 1024 },
  )

  const devices = parseDshowAudioDevices(`${result.stderr}\n${result.stdout}`)
  const first = devices[0]

  if (!first) {
    throw new VoiceError({
      code: "NO_MIC",
      message: "Windows reported no audio input devices.",
      nextStep: "Settings -> System -> Sound -> Input: choose a microphone and test it.",
    })
  }

  return { backend: "dshow", device: `audio=${first.alternative ?? first.name}` }
}

/** Resolve backend + device for the current platform. */
export async function detectCaptureSource(): Promise<CaptureSource> {
  if (process.platform === "win32") return await detectDirectShowSource()
  const backend = await detectCaptureBackend()
  return { backend, device: "default" }
}

/**
 * Record 16 kHz mono PCM.
 *
 * Stopping sends `q` on stdin (ffmpeg finalizes the WAV header), which works on
 * Windows too, where signals do not. SIGINT/SIGKILL are only the fallback.
 */
export function startRecording(options: RecordOptions): Recorder {
  const maxSeconds = options.maxSeconds ?? 60
  const silenceMs = options.silenceMs ?? 1_500
  const noSpeechTimeoutMs = options.noSpeechTimeoutMs ?? 5_000
  const backend = options.backend ?? "pulse"
  const device = options.device ?? "default"
  const startedAt = Date.now()
  const useEndpointing = silenceMs > 0

  const args = [
    "-hide_banner",
    "-nostats",
    "-loglevel",
    "info",
    // Testing/debug escape hatch: feed a file instead of a device, in real time.
    ...(process.env.VOICE_AGENT_INPUT
      ? ["-re", "-i", process.env.VOICE_AGENT_INPUT]
      : ["-f", backend, "-i", device]),
    "-ar",
    "16000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    ...(useEndpointing
      ? ["-af", `silencedetect=noise=-35dB:d=${(silenceMs / 1000).toFixed(2)}`]
      : []),
    "-t",
    String(maxSeconds),
    "-y",
    options.outFile,
  ]

  const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true })

  let settled = false
  let hadSpeech = false
  let reason: RecordReason = "max"
  let killTimer: NodeJS.Timeout | undefined
  let noSpeechTimer: NodeJS.Timeout | undefined
  let probeTimer: NodeJS.Timeout | undefined

  let resolveDone: (result: RecordResult) => void = () => {}
  let rejectDone: (error: unknown) => void = () => {}
  const done = new Promise<RecordResult>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })

  const finalize = (finalReason: RecordReason): void => {
    if (settled) return
    reason = finalReason
    settled = true
    if (killTimer) clearTimeout(killTimer)
    if (noSpeechTimer) clearTimeout(noSpeechTimer)
    if (probeTimer) clearTimeout(probeTimer)

    try {
      // Graceful: ffmpeg rewrites the WAV header on 'q'.
      child.stdin?.write("q")
    } catch {
      // Fall through to signals.
    }

    killTimer = setTimeout(() => {
      child.kill("SIGINT")
      setTimeout(() => child.kill("SIGKILL"), 1_500).unref?.()
    }, 1_500)
    killTimer.unref?.()
  }

  const stop = (): void => finalize("stopped")

  child.on("error", (error) => {
    if (settled) return
    settled = true
    if (noSpeechTimer) clearTimeout(noSpeechTimer)
    rejectDone(
      new VoiceError({
        code: "NO_MIC",
        message: `Could not start ffmpeg: ${error.message}`,
        nextStep: "Install ffmpeg (`voice-agent doctor --fix`).",
        cause: error,
      }),
    )
  })

  child.stderr?.setEncoding("utf8")
  const tracker = new SilenceTracker()
  let announced = false

  child.stderr?.on("data", (chunk: string) => {
    if (!announced) {
      announced = true
      // The device is open: this is when the user can start talking.
      options.onStarted?.()
    }

    for (const line of chunk.split(/\r?\n/)) {
      const event = tracker.feed(line)
      if (event === "speech") {
        hadSpeech = true
        if (noSpeechTimer) clearTimeout(noSpeechTimer)
        if (probeTimer) clearTimeout(probeTimer)
      } else if (event === "silence") {
        finalize("silence")
      }
    }
  })

  if (useEndpointing) {
    noSpeechTimer = setTimeout(() => {
      if (!hadSpeech) finalize("max")
    }, noSpeechTimeoutMs)

    // If the input never reported silence, it has been making sound since the
    // first moment: the user started talking immediately. Without this, the
    // "nobody spoke" timer cuts the recording at 5 s (reported bug).
    probeTimer = setTimeout(() => {
      if (settled || hadSpeech) return
      if (!tracker.everSilent) {
        hadSpeech = true
        if (noSpeechTimer) clearTimeout(noSpeechTimer)
      }
    }, silenceMs + 750)
  }

  child.on("close", (code) => {
    if (killTimer) clearTimeout(killTimer)
    if (noSpeechTimer) clearTimeout(noSpeechTimer)
    if (probeTimer) clearTimeout(probeTimer)

    const durationMs = Date.now() - startedAt
    void (async () => {
      try {
        const info = await stat(options.outFile).catch(() => null)
        if (!info || info.size <= 44) {
          throw new VoiceError({
            code: "EMPTY_AUDIO",
            message: "The recording produced no audio.",
            nextStep: "Check the microphone and its input level, then try again.",
          })
        }
        resolveDone({ file: options.outFile, durationMs, reason, hadSpeech })
      } catch (error) {
        if (error instanceof VoiceError) rejectDone(error)
        else {
          rejectDone(
            new VoiceError({
              code: "IO",
              message: `Recording failed (ffmpeg exit ${String(code)}).`,
              nextStep: "Run `voice-agent doctor` and check the capture device.",
              cause: error,
            }),
          )
        }
      }
    })()
  })

  return { done, stop }
}

export function isSilenceLine(line: string): boolean {
  return SILENCE_START.test(line) || SILENCE_END.test(line)
}
