/**
 * v1.8 (Signature core) — video frame hashing via ffmpeg.
 *
 * Extracts 3 frames (10% / 50% / 90% through the video), each scaled
 * to a 9x8 grayscale raw frame, and folds them into one dHash by
 * majority vote. Same content at another resolution yields a near-
 * identical hash; different content diverges. Everything fails soft
 * (null) — a missing ffmpeg or an unreadable file must never break
 * a completed download.
 */
import { spawn } from 'node:child_process'
import { DHASH_H, DHASH_W, dhashFromGray, majorityHash } from './perceptual.ts'

const FRAME_BYTES = DHASH_W * DHASH_H
const FRAME_TIMEOUT_MS = 20_000

function runCapture(
  bin: string,
  args: string[],
  timeoutMs: number
): Promise<{ code: number; stdout: Buffer }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, args, { windowsHide: true })
    } catch {
      resolve({ code: -1, stdout: Buffer.alloc(0) })
      return
    }
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }, timeoutMs)
    child.stdout?.on('data', (d: Buffer) => chunks.push(d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ code: -1, stdout: Buffer.alloc(0) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout: Buffer.concat(chunks) })
    })
  })
}

/** Duration in seconds via ffprobe; null when unknown. */
export async function probeDurationSec(ffprobe: string, file: string): Promise<number | null> {
  const { code, stdout } = await runCapture(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    FRAME_TIMEOUT_MS
  )
  if (code !== 0) return null
  const n = Number(stdout.toString('utf8').trim())
  return Number.isFinite(n) && n > 0 ? n : null
}

async function frameHashAt(ffmpeg: string, file: string, atSec: number): Promise<string | null> {
  const { code, stdout } = await runCapture(
    ffmpeg,
    [
      '-v',
      'error',
      '-ss',
      String(Math.max(0, atSec)),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      `scale=${DHASH_W}:${DHASH_H},format=gray`,
      '-f',
      'rawvideo',
      '-'
    ],
    FRAME_TIMEOUT_MS
  )
  if (code !== 0 || stdout.length < FRAME_BYTES) return null
  try {
    return dhashFromGray(stdout.subarray(0, FRAME_BYTES))
  } catch {
    return null
  }
}

/**
 * Perceptual hash of a video file, or null when it cannot be hashed
 * (no ffmpeg/ffprobe, not a video, too short). Samples 3 frames and
 * majority-votes so one odd frame cannot poison the hash.
 */
export async function computeFrameHash(
  ffmpeg: string | null,
  ffprobe: string | null,
  file: string
): Promise<string | null> {
  if (!ffmpeg) return null
  const duration = ffprobe ? await probeDurationSec(ffprobe, file) : null
  const points =
    duration && duration > 3 ? [duration * 0.1, duration * 0.5, duration * 0.9] : [1, 3, 5]
  const hashes: string[] = []
  for (const at of points) {
    const h = await frameHashAt(ffmpeg, file, at)
    if (h) hashes.push(h)
  }
  return majorityHash(hashes)
}
