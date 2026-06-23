import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as qr from 'qrcode'
import * as qrcodeTerminal from 'qrcode-terminal'

const tempFiles: Set<string> = new Set()

process.on('exit', () => {
  for (const file of tempFiles) {
    try { fs.unlinkSync(file) } catch { /* ignore */ }
  }
})

export function registerTempFile(filePath: string): void {
  tempFiles.add(filePath)
}

export async function renderQrToTerminal(data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    qrcodeTerminal.generate(data, { small: true }, (result: string | void) => {
      if (typeof result === 'string') {
        console.log(result)
        resolve()
      } else if (result === undefined) {
        resolve()
      } else {
        reject(new Error('Failed to generate terminal QR code'))
      }
    })
  })
}

export async function renderQrToFile(data: string, filePath: string): Promise<void> {
  await qr.toFile(filePath, data, { type: 'png', width: 600 })
}

export function displayQrData(data: string, forceHeader = false): void {
  if (forceHeader || process.stdout.isTTY) {
    console.log('\n--- IAC DATA ---')
    console.log(data)
    console.log('--- END IAC DATA ---\n')
  } else {
    console.log(data)
  }
}

function qrModuleCount(data: string): number {
  try {
    const code = qr.create(data, { errorCorrectionLevel: 'L' })
    return (code.modules?.size as number) || 0
  } catch {
    return 0
  }
}

function terminalQrWidth(data: string): number {
  const modules = qrModuleCount(data)
  if (modules <= 0) return Number.POSITIVE_INFINITY
  // qrcode-terminal in small mode uses half-block characters, so width is roughly modules/2.
  // Add a small margin for safety.
  return Math.ceil(modules / 2) + 4
}

export function canRenderQrInTerminal(data: string): boolean {
  if (!process.stdout.isTTY) return false
  const columns = process.stdout.columns
  if (!columns || columns <= 0) return false
  return columns >= terminalQrWidth(data)
}

export interface AutoRenderResult {
  type: 'terminal' | 'png' | 'raw'
  path?: string
}

export async function renderQrAuto(data: string, fallbackFilePath?: string): Promise<AutoRenderResult> {
  if (!process.stdout.isTTY) {
    console.log(data)
    return { type: 'raw' }
  }

  if (canRenderQrInTerminal(data)) {
    await renderQrToTerminal(data)
    return { type: 'terminal' }
  }

  const filePath = fallbackFilePath || path.join(os.tmpdir(), `airgap-qr-${Date.now()}.png`)
  await renderQrToFile(data, filePath)
  registerTempFile(filePath)
  console.error(`Terminal too narrow for QR code (need ${terminalQrWidth(data)} columns, have ${process.stdout.columns}).`)
  console.error(`QR saved to ${filePath}`)
  return { type: 'png', path: filePath }
}
