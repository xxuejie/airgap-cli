import { execFile, spawn } from 'child_process'
import { promises as fs } from 'fs'
import * as path from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export interface GpgStoreOptions {
  storeDir: string
  recipient?: string
  symmetric?: boolean
  passphrase?: string
}

export type SecretType = 'mnemonic' | 'raw' | 'derived'

export interface SecretRecord {
  type: SecretType
  name: string
  protocol: string
  createdAt: string
  // For mnemonic secrets: base derivation path and last used address index
  derivationPath?: string
  lastIndex?: number
  // For derived secrets: reference to another secret file (relative name without .gpg)
  parent?: string
  // For raw secrets: optional public key or address hint stored in metadata
  publicKey?: string
  address?: string
}

export interface LoadedSecret extends SecretRecord {
  payload: string
}

export interface GpgBackend {
  encrypt(data: Buffer, targetFile: string): Promise<void>
  decrypt(sourceFile: string): Promise<Buffer>
  isAvailable(): Promise<boolean>
}

function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function timestampName(): string {
  const now = new Date()
  return now.toISOString().replace(/[:.]/g, '-')
}

export class GpgPasswordStore {
  private readonly storeDir: string
  private readonly gpg: GpgBackend

  constructor(options: GpgStoreOptions) {
    this.storeDir = options.storeDir
    this.gpg = options.recipient
      ? new AsymmetricGpgBackend(options.recipient, options.passphrase)
      : new SymmetricGpgBackend(options.passphrase)
  }

  public async init(): Promise<void> {
    const available = await this.gpg.isAvailable()
    if (!available) {
      throw new Error('GPG is not available on this system. Install GnuPG or use a different store.')
    }
    await fs.mkdir(this.storeDir, { recursive: true })
  }

  private protocolDir(protocol: string): string {
    return path.join(this.storeDir, sanitizeName(protocol))
  }

  private secretPath(record: SecretRecord): string {
    return path.join(this.protocolDir(record.protocol), `${sanitizeName(record.name)}.gpg`)
  }

  private metadataPath(record: SecretRecord): string {
    return path.join(this.protocolDir(record.protocol), `${sanitizeName(record.name)}.json`)
  }

  public async listSecrets(protocol?: string): Promise<SecretRecord[]> {
    const results: SecretRecord[] = []
    const protocols = protocol ? [protocol] : await this.listProtocols()
    for (const p of protocols) {
      const dir = this.protocolDir(p)
      try {
        const entries = await fs.readdir(dir)
        for (const entry of entries) {
          if (!entry.endsWith('.json')) continue
          const raw = await fs.readFile(path.join(dir, entry), 'utf-8')
          try {
            results.push(JSON.parse(raw))
          } catch {
            // ignore malformed metadata
          }
        }
      } catch (err: any) {
        if (err.code !== 'ENOENT') throw err
      }
    }
    return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  public async listProtocols(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.storeDir, { withFileTypes: true })
      return entries.filter((e) => e.isDirectory()).map((e) => e.name)
    } catch (err: any) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  }

  public async uniqueName(protocol: string, name?: string): Promise<string> {
    const base = sanitizeName(name || timestampName())
    const dir = this.protocolDir(protocol)
    await fs.mkdir(dir, { recursive: true })
    const target = path.join(dir, `${base}.gpg`)
    try {
      await fs.access(target)
      if (name) {
        // user-specified name conflict: append timestamp
        return `${base}-${timestampName()}`
      }
      // timestamp conflict: append counter
      let counter = 1
      while (true) {
        const candidate = `${base}-${counter}`
        try {
          await fs.access(path.join(dir, `${candidate}.gpg`))
          counter++
        } catch {
          return candidate
        }
      }
    } catch {
      return base
    }
  }

  public async saveSecret(record: SecretRecord, payload: string): Promise<SecretRecord> {
    const dir = this.protocolDir(record.protocol)
    await fs.mkdir(dir, { recursive: true })
    const secretFile = this.secretPath(record)
    const metaFile = this.metadataPath(record)
    await this.gpg.encrypt(Buffer.from(payload, 'utf-8'), secretFile)
    await fs.writeFile(metaFile, JSON.stringify(record, null, 2))
    return record
  }

  public async loadSecret(record: SecretRecord): Promise<LoadedSecret> {
    const secretFile = this.secretPath(record)
    const decrypted = await this.gpg.decrypt(secretFile)
    return { ...record, payload: decrypted.toString('utf-8') }
  }

  public async loadSecretByName(protocol: string, name: string): Promise<LoadedSecret | undefined> {
    const record = await this.findSecret(protocol, name)
    if (!record) return undefined
    return this.loadSecret(record)
  }

  public async findSecret(protocol: string, name: string): Promise<SecretRecord | undefined> {
    const records = await this.listSecrets(protocol)
    return records.find((r) => r.name === name)
  }

  public async updateSecret(record: SecretRecord): Promise<void> {
    const metaFile = this.metadataPath(record)
    await fs.writeFile(metaFile, JSON.stringify(record, null, 2))
  }

  public async deleteSecret(record: SecretRecord): Promise<void> {
    const secretFile = this.secretPath(record)
    const metaFile = this.metadataPath(record)
    try { await fs.unlink(secretFile) } catch { /* ignore */ }
    try { await fs.unlink(metaFile) } catch { /* ignore */ }
  }
}

class SymmetricGpgBackend implements GpgBackend {
  constructor(private readonly passphrase?: string) {}

  async encrypt(data: Buffer, targetFile: string): Promise<void> {
    const args = ['--batch', '--yes', '--pinentry-mode', 'loopback']
    if (this.passphrase) {
      args.push('--passphrase-fd', '3')
    }
    args.push('--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--output', targetFile, '-')
    await runGpgWithPassphrase(args, this.passphrase, data)
  }

  async decrypt(sourceFile: string): Promise<Buffer> {
    const args = ['--batch', '--yes', '--pinentry-mode', 'loopback']
    if (this.passphrase) {
      args.push('--passphrase-fd', '3')
    }
    args.push('--decrypt', sourceFile)
    return runGpgWithPassphraseAndCapture(args, this.passphrase)
  }

  async isAvailable(): Promise<boolean> {
    try {
      await execFileAsync('gpg', ['--version'])
      return true
    } catch {
      return false
    }
  }
}

class AsymmetricGpgBackend implements GpgBackend {
  constructor(private readonly recipient: string, private readonly passphrase?: string) {}

  async encrypt(data: Buffer, targetFile: string): Promise<void> {
    const args = ['--batch', '--yes', '--pinentry-mode', 'loopback']
    if (this.passphrase) {
      args.push('--passphrase-fd', '3')
    }
    args.push('--trust-model', 'always', '--encrypt', '--recipient', this.recipient, '--output', targetFile, '-')
    await runGpgWithPassphrase(args, this.passphrase, data)
  }

  async decrypt(sourceFile: string): Promise<Buffer> {
    const args = ['--batch', '--yes', '--pinentry-mode', 'loopback']
    if (this.passphrase) {
      args.push('--passphrase-fd', '3')
    }
    args.push('--decrypt', sourceFile)
    return runGpgWithPassphraseAndCapture(args, this.passphrase)
  }

  async isAvailable(): Promise<boolean> {
    try {
      await execFileAsync('gpg', ['--version'])
      return true
    } catch {
      return false
    }
  }
}

function runGpg(args: string[], stdio: any): ReturnType<typeof spawn> {
  return spawn('gpg', args, { stdio })
}

async function runGpgWithPassphrase(args: string[], passphrase: string | undefined, stdinData: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = runGpg(args, ['pipe', 'ignore', 'pipe', 'pipe'])
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`gpg failed with code ${code}: ${stderr}`))
      }
    })
    if (passphrase && child.stdio[3]) {
      const fd = child.stdio[3] as import('stream').Writable
      fd.write(passphrase)
      fd.end()
    }
    child.stdin?.write(stdinData)
    child.stdin?.end()
  })
}

async function runGpgWithPassphraseAndCapture(args: string[], passphrase: string | undefined): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = runGpg(args, ['ignore', 'pipe', 'pipe', 'pipe'])
    const chunks: Buffer[] = []
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks))
      } else {
        reject(new Error(`gpg failed with code ${code}: ${stderr}`))
      }
    })
    if (passphrase && child.stdio[3]) {
      const fd = child.stdio[3] as import('stream').Writable
      fd.write(passphrase)
      fd.end()
    }
  })
}
