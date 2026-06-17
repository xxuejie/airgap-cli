import { execFile, execFileSync, spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export interface CameraScanOptions {
  device?: string
  timeoutMs?: number
  intervalMs?: number
  warmupMs?: number
  maxAttempts?: number
}

const DEFAULT_TIMEOUT_MS = 60000
const DEFAULT_INTERVAL_MS = 1000
const DEFAULT_WARMUP_MS = 1500

function findCameraDevice(): string | undefined {
  try {
    const devices = fs.readdirSync('/dev').filter((name) => name.startsWith('video'))
    if (devices.length === 0) {
      return undefined
    }
    devices.sort()
    return `/dev/${devices[0]}`
  } catch {
    return undefined
  }
}

function commandExists(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export async function scanQrFromCamera(options: CameraScanOptions = {}): Promise<string> {
  const device = options.device || findCameraDevice()
  if (!device) {
    throw new Error('No camera device found. Connect a USB camera or specify --camera-device.')
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const warmupMs = options.warmupMs ?? DEFAULT_WARMUP_MS
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const maxAttempts = options.maxAttempts && options.maxAttempts > 0 ? options.maxAttempts : Number.POSITIVE_INFINITY

  const errors: string[] = []

  if (commandExists('zbarcam')) {
    try {
      return await scanWithZbarcam(device, timeoutMs, warmupMs)
    } catch (err) {
      errors.push(`zbarcam: ${formatError(err)}`)
    }
  }

  if (commandExists('fswebcam') && commandExists('zbarimg')) {
    try {
      return await scanWithFswebcamZbarimg(device, timeoutMs, intervalMs, warmupMs, maxAttempts)
    } catch (err) {
      errors.push(`fswebcam+zbarimg: ${formatError(err)}`)
    }
  }

  if (commandExists('fswebcam')) {
    try {
      return await scanWithFswebcamJsqr(device, timeoutMs, intervalMs, warmupMs, maxAttempts)
    } catch (err) {
      errors.push(`fswebcam+jsqr: ${formatError(err)}`)
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Camera scan failed. ${errors.join('; ')}. ` +
        'Install zbar-tools (recommended: zbarcam + zbarimg) or fswebcam, or provide the IAC string/file directly.'
    )
  }

  throw new Error(
    'No camera scanning tools available. Install zbar-tools (recommended: zbarcam + zbarimg) or fswebcam, or provide the IAC string/file directly.'
  )
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

async function scanWithZbarcam(device: string, timeoutMs: number, warmupMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ['--raw', '--nodisplay', device]
    const proc = spawn('zbarcam', args)
    let settled = false
    let warmupTimer: NodeJS.Timeout | null = null
    let scanTimer: NodeJS.Timeout | null = null

    const cleanup = () => {
      if (warmupTimer) clearTimeout(warmupTimer)
      if (scanTimer) clearTimeout(scanTimer)
      proc.kill()
    }

    const fail = (reason: string | Error) => {
      if (!settled) {
        settled = true
        cleanup()
        reject(reason instanceof Error ? reason : new Error(reason))
      }
    }

    scanTimer = setTimeout(() => {
      fail(`Camera scan timed out after ${timeoutMs}ms`)
    }, timeoutMs)

    warmupTimer = setTimeout(() => {
      // zbarcam is now warmed up; any stdout data after this point is a real scan result.
      warmupTimer = null
    }, warmupMs)

    proc.stdout.on('data', (chunk: Buffer) => {
      const line = chunk.toString().trim()
      if (line && !settled && !warmupTimer) {
        // Warmup already fired; accept result immediately.
        settled = true
        cleanup()
        resolve(line)
      }
    })

    proc.stderr.on('data', () => {
      // ignore zbarcam chatter
    })

    proc.on('error', (err) => {
      fail(err)
    })

    proc.on('exit', (code) => {
      fail(`zbarcam exited (code ${code ?? 'unknown'}) without scanning a QR code`)
    })
  })
}

async function scanWithFswebcamZbarimg(
  device: string,
  timeoutMs: number,
  intervalMs: number,
  warmupMs: number,
  maxAttempts: number
): Promise<string> {
  const tmpFile = path.join(os.tmpdir(), `airgap-scan-${Date.now()}-${Math.random().toString(36).slice(2)}.png`)
  const start = Date.now()
  const resolutions = ['1920x1080', '1280x720', '800x600']
  let attempt = 0
  let lastError: Error | undefined

  await delay(warmupMs)

  try {
    while (Date.now() - start < timeoutMs && attempt < maxAttempts) {
      attempt++
      const resolution = resolutions[attempt % resolutions.length]
      try {
        await execFileAsync('fswebcam', [
          '-d',
          device,
          '-r',
          resolution,
          '--no-banner',
          '--skip',
          '2',
          tmpFile
        ])
        const { stdout } = await execFileAsync('zbarimg', ['--raw', '--quiet', tmpFile])
        const code = stdout.trim()
        if (code) {
          return code
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
      await delay(intervalMs + attempt * 100)
    }
  } finally {
    try {
      fs.unlinkSync(tmpFile)
    } catch {
      // ignore cleanup errors
    }
  }

  const reason = lastError ? `: ${lastError.message}` : ''
  throw new Error(`fswebcam+zbarimg gave up after ${attempt} attempt(s) (${Date.now() - start}ms)${reason}`)
}

async function scanWithFswebcamJsqr(
  device: string,
  timeoutMs: number,
  intervalMs: number,
  warmupMs: number,
  maxAttempts: number
): Promise<string> {
  const tmpFile = path.join(os.tmpdir(), `airgap-scan-${Date.now()}-${Math.random().toString(36).slice(2)}.png`)
  const start = Date.now()
  const resolutions = ['1920x1080', '1280x720', '800x600']
  let attempt = 0
  let lastError: Error | undefined

  await delay(warmupMs)

  try {
    while (Date.now() - start < timeoutMs && attempt < maxAttempts) {
      attempt++
      const resolution = resolutions[attempt % resolutions.length]
      try {
        await execFileAsync('fswebcam', [
          '-d',
          device,
          '-r',
          resolution,
          '--no-banner',
          '--skip',
          '2',
          tmpFile
        ])
        const code = await decodeQrWithJsqr(tmpFile)
        if (code) {
          return code
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
      await delay(intervalMs + attempt * 100)
    }
  } finally {
    try {
      fs.unlinkSync(tmpFile)
    } catch {
      // ignore cleanup errors
    }
  }

  const reason = lastError ? `: ${lastError.message}` : ''
  throw new Error(`fswebcam+jsqr gave up after ${attempt} attempt(s) (${Date.now() - start}ms)${reason}`)
}

async function decodeQrWithJsqr(imagePath: string): Promise<string | null> {
  const Jimp = (await import('jimp')).default
  const jsQR = (await import('jsqr')).default
  const image = await Jimp.read(imagePath)
  const { data, width, height } = image.bitmap
  const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height)
  return code?.data ?? null
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
