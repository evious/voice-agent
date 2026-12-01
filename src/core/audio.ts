import { readFile } from "node:fs/promises"

/**
 * Duration of a PCM WAV file, read from the header.
 *
 * Avoids depending on ffprobe just to report "3.2 s": the header already says it.
 * Returns null for anything that is not a readable RIFF/WAVE file.
 */
export async function wavDurationMs(file: string): Promise<number | null> {
  let buffer: Buffer
  try {
    buffer = await readFile(file)
  } catch {
    return null
  }

  if (buffer.length < 44) return null
  if (buffer.toString("ascii", 0, 4) !== "RIFF") return null
  if (buffer.toString("ascii", 8, 12) !== "WAVE") return null

  let offset = 12
  let byteRate = 0
  let dataSize = 0

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8

    if (id === "fmt " && body + 12 <= buffer.length) {
      byteRate = buffer.readUInt32LE(body + 8)
    }

    if (id === "data") {
      dataSize = Math.min(size, buffer.length - body)
      break
    }

    // Chunks are word-aligned.
    offset = body + size + (size % 2)
  }

  if (byteRate <= 0 || dataSize <= 0) return null
  return Math.round((dataSize / byteRate) * 1000)
}
