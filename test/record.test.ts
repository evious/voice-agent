import { describe, expect, it } from "vitest"

import { SilenceTracker, isSilenceLine, parseDshowAudioDevices } from "../src/core/record.js"

describe("SilenceTracker", () => {
  it("ignores leading silence so it does not cut the user off", () => {
    const tracker = new SilenceTracker()
    expect(tracker.feed("[silencedetect @ 0x1] silence_start: 0")).toBeUndefined()
    expect(tracker.feed("[silencedetect @ 0x1] silence_start: 1.02")).toBeUndefined()
    expect(tracker.hasSpeech).toBe(false)
  })

  it("marks speech when audio resumes", () => {
    const tracker = new SilenceTracker()
    tracker.feed("silence_start: 0")
    expect(tracker.feed("[silencedetect @ 0x1] silence_end: 1.48 | silence_duration: 1.48")).toBe("speech")
    expect(tracker.hasSpeech).toBe(true)
  })

  it("ends the utterance on the silence that follows speech", () => {
    const tracker = new SilenceTracker()
    tracker.feed("silence_end: 1.48")
    expect(tracker.feed("silence_start: 4.2")).toBe("silence")
  })

  it("keeps returning speech for every later resumption", () => {
    const tracker = new SilenceTracker()
    tracker.feed("silence_end: 1")
    tracker.feed("silence_start: 3")
    expect(tracker.feed("silence_end: 4")).toBe("speech")
  })

  it("ignores unrelated ffmpeg output", () => {
    const tracker = new SilenceTracker()
    expect(tracker.feed("size=      62KiB time=00:00:02.00 bitrate= 255.7kbits/s")).toBeUndefined()
    expect(tracker.feed("")).toBeUndefined()
    expect(tracker.hasSpeech).toBe(false)
  })

  it("records whether any silence was ever reported", () => {
    const quiet = new SilenceTracker()
    expect(quiet.everSilent).toBe(false)
    quiet.feed("silence_start: 0")
    expect(quiet.everSilent).toBe(true)
  })

  it("treats continuous sound (no silence line) as speech in progress", () => {
    const talking = new SilenceTracker()
    talking.feed("size=      31KiB time=00:00:01.50 bitrate= 170.2kbits/s")
    // No silencedetect line: the microphone never went quiet, so the recorder
    // must assume the user started talking immediately.
    expect(talking.everSilent).toBe(false)
  })
})

describe("isSilenceLine", () => {
  it("recognises both markers", () => {
    expect(isSilenceLine("silence_start: 1.2")).toBe(true)
    expect(isSilenceLine("silence_end: 2.4 | silence_duration: 1.2")).toBe(true)
    expect(isSilenceLine("frame= 12 fps=0.0")).toBe(false)
  })
})

describe("parseDshowAudioDevices", () => {
  // Real output from a Spanish Windows 11 machine (ffmpeg 7.1).
  const output = `[dshow @ 000002acfbef6b40] Could not enumerate video devices (or none found).
[dshow @ 000002acfbef6b40] "Microphone (High Definition Audio Device)" (audio)
[dshow @ 000002acfbef6b40]   Alternative name "@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{AABD7D93-815C-47DD-AD3A-7B6C27DD7100}"
[in#0 @ 000002acfbef9e80] Error opening input: Immediate exit requested`

  it("pairs the localized name with its stable alternative name", () => {
    const devices = parseDshowAudioDevices(output)
    expect(devices).toEqual([
      {
        name: "Microphone (High Definition Audio Device)",
        alternative:
          "@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{AABD7D93-815C-47DD-AD3A-7B6C27DD7100}",
      },
    ])
  })

  it("ignores video devices", () => {
    const withVideo = `[dshow @ 0] "HD Webcam" (video)\n[dshow @ 0]   Alternative name "@device_pnp_foo"\n`
    expect(parseDshowAudioDevices(withVideo)).toEqual([])
  })

  it("returns nothing when there are no devices", () => {
    expect(parseDshowAudioDevices("Could not enumerate video devices (or none found).")).toEqual([])
  })
})
