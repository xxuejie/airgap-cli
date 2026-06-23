import './module-redirect'
import './warning-filter'

import { Command } from 'commander'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as readline from 'readline'
import { IACMessageType } from '@airgap/serializer'
import { importMnemonic, generateMnemonic, deriveKeyPair, fingerprintFromMnemonic, generateRawKeyPair, deriveRawPublicKey } from './crypto/mnemonic'
import { ProtocolRegistry } from './protocols/registry'
import { buildAccountShareMessage, deserializeDataWithVersion, IacMessage, serializeMessages, serializeTransactionResponseForVersion } from './serializer/iac'
import { GpgPasswordStore, SecretRecord } from './store/gpg-store'
import { displayQrData, renderQrToFile, renderQrToTerminal, renderQrAuto, registerTempFile } from './ui/qr'
import { scanQrFromCamera } from './ui/qr-scan'

const DEFAULT_STORE_DIR = process.env.AIRGAP_CLI_STORAGE_PATH || path.join(os.homedir(), '.airgap-cli')

const CONFIG_FILENAME = 'config.json'

interface VaultConfig {
  recipient?: string
}

async function readConfig(storeDir: string): Promise<VaultConfig> {
  try {
    const raw = await fs.promises.readFile(path.join(storeDir, CONFIG_FILENAME), 'utf-8')
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

async function writeConfig(storeDir: string, config: VaultConfig): Promise<void> {
  await fs.promises.mkdir(storeDir, { recursive: true })
  await fs.promises.writeFile(path.join(storeDir, CONFIG_FILENAME), JSON.stringify(config, null, 2))
}

function getPassphrase(options: any): string | undefined {
  return options.passphrase || process.env.AIRGAP_PASSPHRASE
}

const STDIN_MAX_BYTES = 10 * 1024 * 1024

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    let bytesRead = 0
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      bytesRead += chunk.length
      if (bytesRead > STDIN_MAX_BYTES) {
        reject(new Error(`Input exceeds ${STDIN_MAX_BYTES} byte limit.`))
        process.stdin.destroy()
        return
      }
      data += chunk
    })
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', reject)
  })
}

async function prompt(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await new Promise<string>((resolve, reject) => {
      rl.question(question, (answer) => resolve(answer.trim()))
      rl.on('close', () => {
        reject(new Error('Input closed.'))
      })
    })
  } finally {
    rl.close()
  }
}

async function confirm(question: string): Promise<boolean> {
  const answer = await prompt(`${question} (y/N) `)
  return answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes'
}

function defaultBasePath(protocol: string): string {
  switch (protocol) {
    case 'eth':
      return "m/44'/60'/0'/0"
    case 'btc':
      return "m/44'/0'/0'/0"
    case 'btc_segwit':
      return "m/49'/0'/0'/0"
    case 'btc_taproot':
      return "m/86'/0'/0'/0"
    default:
      throw new Error(`Unknown protocol '${protocol}'. Use --path to specify a derivation path.`)
  }
}

async function deriveAddress(protocol: string, publicKey: string, registry?: ProtocolRegistry): Promise<string> {
  const reg = registry ?? new ProtocolRegistry()
  if (!registry) await reg.init()
  const entry = reg.get(protocol as any)
  if (!entry) {
    throw new Error(`Protocol ${protocol} not supported`)
  }
  const offlineProtocol = await entry.createOfflineProtocol()
  const result = await offlineProtocol.getAddressFromPublicKey({ type: 'pub', value: publicKey, format: 'hex' })
  return typeof result === 'string' ? result : result.address
}

async function selectRecord(records: SecretRecord[], promptText: string): Promise<SecretRecord | undefined> {
  if (records.length === 0) return undefined
  if (records.length === 1) return records[0]
  console.log(promptText)
  records.forEach((r, i) => {
    const extra = r.type === 'derived' ? ` ← ${r.parent}${r.derivationPath ? ':' + r.derivationPath : ''}` : ''
    const keyHint = r.address || r.publicKey || ''
    console.log(`  ${i + 1}. ${r.protocol}/${r.name} (${r.type})${extra} ${keyHint}`)
  })
  const answer = await prompt('Select: ')
  const index = parseInt(answer, 10) - 1
  if (isNaN(index) || index < 0 || index >= records.length) {
    console.error('Invalid selection.')
    process.exit(1)
  }
  return records[index]
}

async function makeStore(options: any): Promise<GpgPasswordStore> {
  const config = await readConfig(options.dir)
  const recipient = options.recipient || config.recipient
  return new GpgPasswordStore({
    storeDir: options.dir,
    recipient,
    passphrase: getPassphrase(options)
  })
}

async function resolveSecret(
  store: GpgPasswordStore,
  protocol?: string,
  name?: string,
  filter?: (r: SecretRecord) => boolean
): Promise<SecretRecord | undefined> {
  let records = await store.listSecrets(protocol)
  if (filter) records = records.filter(filter)
  if (name) return records.find((r) => r.name === name)
  return selectRecord(records, 'Multiple secrets found, select one:')
}

function suffixOutputPath(filePath: string, messageIndex: number, chunkIndex: number): string {
  const ext = path.extname(filePath)
  const base = filePath.slice(0, filePath.length - ext.length)
  return `${base}_${messageIndex}_${chunkIndex}${ext}`
}

async function main(): Promise<void> {
  const program = new Command()
  program.name('airgap').description('CLI AirGap Vault').version('0.1.0')

  program
    .command('init')
    .description('Initialize the vault store')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('-r, --recipient <recipient>', 'GPG recipient for asymmetric encryption')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (options) => {
      const store = await makeStore(options)
      await store.init()
      if (options.recipient) {
        await writeConfig(options.dir, { recipient: options.recipient })
        console.log(`Initialized AirGap CLI vault at ${options.dir} (GPG recipient: ${options.recipient})`)
      } else {
        console.log(`Initialized AirGap CLI vault at ${options.dir}`)
      }
    })

  program
    .command('generate')
    .description('Generate a new secret (mnemonic or raw key)')
    .argument('<protocol>', 'protocol symbol (eth, btc, ...)')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('-n, --name <name>', 'secret name (default: timestamp)')
    .option('--raw', 'generate a raw private key instead of a mnemonic')
    .option('-w, --words <count>', 'word count (mnemonic only)', '24')
    .option('--path <path>', 'base derivation path for mnemonic (default: AirGap path)')
    .option('--entropy-file <file>', 'extra entropy file')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (protocol, options) => {
      const store = await makeStore(options)
      await store.init()
      const name = await store.uniqueName(protocol, options.name)

      if (options.raw) {
        const { secretKey, publicKey } = generateRawKeyPair()
        const address = await deriveAddress(protocol, publicKey)
        const record: SecretRecord = {
          type: 'raw',
          name,
          protocol,
          createdAt: new Date().toISOString(),
          publicKey,
          address
        }
        await store.saveSecret(record, secretKey)
        console.log(`Generated raw key: ${protocol}/${name}`)
        console.log(`Address: ${address}`)
        console.log(`Public key: ${publicKey}`)
        return
      }

      const wordCount = parseInt(options.words, 10)
      if (![12, 15, 18, 21, 24].includes(wordCount)) {
        console.error(`Invalid word count: ${options.words}. Must be one of: 12, 15, 18, 21, 24`)
        process.exit(1)
      }
      const extraEntropy = options.entropyFile ? fs.readFileSync(options.entropyFile) : undefined
      const { mnemonic } = await generateMnemonic(wordCount as 12 | 15 | 18 | 21 | 24, extraEntropy)
      const basePath = options.path || defaultBasePath(protocol)

      console.log('\nGenerated mnemonic:')
      console.log(mnemonic)
      console.log(`\nName: ${name}`)
      console.log(`Base path: ${basePath}`)
      console.log('\nWrite it down. It will now be encrypted and stored.')

      const record: SecretRecord = {
        type: 'mnemonic',
        name,
        protocol,
        createdAt: new Date().toISOString(),
        derivationPath: basePath,
        lastIndex: -1
      }

      await store.saveSecret(record, mnemonic)
      console.log(`Secret saved as ${protocol}/${name}`)
    })

  program
    .command('import')
    .description('Import an existing secret (mnemonic or raw key)')
    .argument('<protocol>', 'protocol symbol')
    .argument('<secret>', 'mnemonic words or raw private key (hex)')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('-n, --name <name>', 'secret name (default: timestamp)')
    .option('--raw', 'treat the argument as a raw private key')
    .option('--path <path>', 'base derivation path (mnemonic only, default: AirGap path)')
    .option('--public-key <publicKey>', 'public key hint (raw key only, auto-derived if omitted)')
    .option('--address <address>', 'address hint (raw key only, auto-derived if omitted)')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (protocol, secret, options) => {
      const store = await makeStore(options)
      await store.init()
      const name = await store.uniqueName(protocol, options.name)

      if (options.raw) {
        const clean = secret.replace(/^0x/, '')
        let publicKey = options.publicKey
        let address = options.address
        if (!publicKey || !address) {
          const derived = deriveRawPublicKey(clean)
          if (!publicKey) publicKey = derived
          if (!address) {
            try {
              address = await deriveAddress(protocol, derived)
            } catch {
              // leave undefined if protocol not supported
            }
          }
        }
        const record: SecretRecord = {
          type: 'raw',
          name,
          protocol,
          createdAt: new Date().toISOString(),
          publicKey,
          address
        }
        await store.saveSecret(record, clean)
        console.log(`Raw secret imported as ${protocol}/${name}`)
        if (address) console.log(`Address: ${address}`)
        if (publicKey) console.log(`Public key: ${publicKey}`)
        return
      }

      const { mnemonic: normalized } = await importMnemonic(secret)
      const basePath = options.path || defaultBasePath(protocol)

      const record: SecretRecord = {
        type: 'mnemonic',
        name,
        protocol,
        createdAt: new Date().toISOString(),
        derivationPath: basePath,
        lastIndex: -1
      }

      await store.saveSecret(record, normalized)
      console.log(`Secret imported and saved as ${protocol}/${name}`)
      console.log(`Base path: ${basePath}`)
    })

  program
    .command('add-account')
    .description('Derive an account from a mnemonic secret')
    .argument('<protocol>', 'protocol symbol')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('--parent <name>', 'parent mnemonic secret name')
    .option('--path <path>', 'explicit derivation path (default: next index under parent base path)')
    .option('-n, --name <name>', 'derived account name (default: auto)')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (protocol, options) => {
      const store = await makeStore(options)
      await store.init()

      const parentName = options.parent || (await prompt('Parent mnemonic name: '))
      const parentRecord = await store.findSecret(protocol, parentName)
      if (!parentRecord) {
        console.error(`Mnemonic secret ${protocol}/${parentName} not found`)
        process.exit(1)
      }
      if (parentRecord.type !== 'mnemonic') {
        console.error(`Secret ${protocol}/${parentName} is not a mnemonic`)
        process.exit(1)
      }

      const loaded = await store.loadSecret(parentRecord)

      let derivationPath: string
      let updatedParent = false

      if (options.path) {
        derivationPath = options.path
      } else {
        const basePath = parentRecord.derivationPath || defaultBasePath(protocol)
        const nextIndex = (parentRecord.lastIndex ?? -1) + 1
        derivationPath = `${basePath}/${nextIndex}`
        parentRecord.lastIndex = nextIndex
        parentRecord.derivationPath = basePath
        updatedParent = true
      }

      const { publicKey } = await deriveKeyPair(loaded.payload, derivationPath)
      const address = await deriveAddress(protocol, publicKey)

      const defaultName = options.path
        ? `${parentName}-${options.path.replace(/[^a-zA-Z0-9_-]/g, '_')}`
        : `${parentName}-${(parentRecord.lastIndex ?? 0)}`
      const name = await store.uniqueName(protocol, options.name || defaultName)

      const record: SecretRecord = {
        type: 'derived',
        name,
        protocol,
        createdAt: new Date().toISOString(),
        parent: parentName,
        derivationPath,
        publicKey,
        address
      }

      const payload = JSON.stringify({ parent: parentName, path: derivationPath })
      if (updatedParent) {
        await store.updateSecret(parentRecord)
      }
      await store.saveSecret(record, payload)
      console.log(`Added account: ${address}`)
      console.log(`Public key: ${publicKey}`)
      console.log(`Path: ${derivationPath}`)
      console.log(`Saved as ${protocol}/${name}`)
    })

  program
    .command('list')
    .description('List stored secrets')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('--protocol <protocol>', 'filter by protocol')
    .action(async (options) => {
      const store = await makeStore(options)
      await store.init()
      const secrets = await store.listSecrets(options.protocol)
      if (secrets.length === 0) {
        console.log('No secrets stored.')
        return
      }
      for (const secret of secrets) {
        const extra = secret.type === 'derived' ? ` ← ${secret.parent}${secret.derivationPath ? ':' + secret.derivationPath : ''}` : ''
        const keyHint = secret.address || secret.publicKey || ''
        console.log(`${secret.protocol}/${secret.name}  ${secret.type}${extra}  ${keyHint}`)
      }
    })

  program
    .command('delete')
    .description('Delete a stored secret')
    .argument('[protocol]', 'protocol symbol')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('-n, --name <name>', 'secret name')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (protocol, options) => {
      const store = await makeStore(options)
      await store.init()
      const record = await resolveSecret(store, protocol, options.name)
      if (!record) {
        console.error('No secret found')
        process.exit(1)
      }
      const confirmed = await confirm(`Delete ${record.protocol}/${record.name}?`)
      if (!confirmed) {
        console.error('Aborted.')
        process.exit(1)
      }
      await store.deleteSecret(record)
      console.log(`Deleted ${record.protocol}/${record.name}`)
    })

  program
    .command('sync')
    .description('Generate an account-share QR for AirGap Wallet')
    .argument('[protocol]', 'protocol symbol')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('-n, --name <name>', 'secret name')
    .option('-o, --output <file>', 'output PNG file')
    .option('-t, --terminal', 'force render QR in terminal')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (protocol, options) => {
      const store = await makeStore(options)
      await store.init()

      const record = await resolveSecret(store, protocol, options.name, (r) => r.type !== 'mnemonic')
      if (!record) {
        console.error('No account secret found')
        process.exit(1)
      }

      const loaded = await loadAccountSecret(store, record)
      if (!loaded.publicKey) {
        console.error('Account has no public key')
        process.exit(1)
      }

      const masterFingerprint = record.type === 'derived' && record.parent
        ? await fingerprintForParent(store, record.protocol, record.parent)
        : fingerprintFromPublicKey(loaded.publicKey)

      const message = await buildAccountShareMessage({
        protocol: record.protocol as any,
        publicKey: loaded.publicKey,
        derivationPath: record.derivationPath || defaultBasePath(record.protocol) + '/0',
        isExtendedPublicKey: false,
        masterFingerprint,
        groupId: masterFingerprint,
        groupLabel: record.name,
        isActive: true
      })

      const serialized = await serializeMessages([message])

      if (options.output) {
        await renderQrToFile(serialized, options.output)
        console.error(`QR saved to ${options.output}`)
      } else if (options.terminal) {
        displayQrData(serialized, true)
        await renderQrToTerminal(serialized)
      } else {
        await renderQrAuto(serialized, options.output)
      }
    })

  program
    .command('sign')
    .description('Sign a transaction or message from an IAC string, stdin, file, or camera')
    .argument('[iac]', 'IAC serialized string or path to file')
    .option('-d, --dir <dir>', 'store directory', DEFAULT_STORE_DIR)
    .option('--file', 'treat argument as file path')
    .option('--camera', 'scan the IAC string from a USB camera QR code')
    .option('--camera-device <device>', 'camera device path (default: first /dev/video*)')
    .option('--camera-timeout <ms>', 'camera scan timeout in milliseconds', '60000')
    .option('--camera-warmup <ms>', 'camera warmup delay before scanning', '1500')
    .option('--camera-retries <n>', 'max capture attempts (0 = unlimited until timeout)', '0')
    .option('-o, --output <file>', 'output signed IAC to PNG file')
    .option('-t, --terminal', 'force render signed QR in terminal')
    .option('-p, --passphrase <passphrase>', 'GPG passphrase (or set AIRGAP_PASSPHRASE env var)')
    .action(async (iac, options) => {
      let data: string
      if (options.camera) {
        console.error('Scanning QR code from camera...')
        data = await scanQrFromCamera({
          device: options.cameraDevice,
          timeoutMs: parseInt(options.cameraTimeout, 10),
          warmupMs: parseInt(options.cameraWarmup, 10),
          maxAttempts: parseInt(options.cameraRetries, 10)
        })
        console.error('QR code scanned successfully.')
      } else if (!iac) {
        if (!process.stdin.isTTY) {
          data = (await readStdin()).trim()
        } else {
          console.error('Provide an IAC string, use --file with a path, pipe via stdin, or use --camera')
          process.exit(1)
        }
      } else {
        try {
          data = options.file ? fs.readFileSync(iac, 'utf-8').trim() : iac
        } catch (err: any) {
          if (err.code === 'ENOENT') {
            console.error(`File not found: ${iac}`)
          } else {
            console.error(`Error reading file ${iac}: ${err.message}`)
          }
          process.exit(1)
        }
      }
      const store = await makeStore(options)
      await store.init()
      const registry = new ProtocolRegistry()
      await registry.init()

      const { messages, version } = await deserializeDataWithVersion(data)
      if (messages.length === 0) {
        console.error('No valid messages found')
        process.exit(1)
      }

      let messageIndex = 0
      for (const message of messages) {
        if (message.type === IACMessageType.TransactionSignRequest) {
          const payload = message.payload as any
          const publicKey = payload.publicKey
          const record = await findSecretByPublicKey(store, publicKey)
          if (!record) {
            console.error(`No secret found for public key ${publicKey}`)
            process.exit(1)
          }

          const loaded = await loadAccountSecret(store, record)
          if (!loaded.secretKey) {
            console.error(`Could not derive private key for ${record.protocol}/${record.name}`)
            process.exit(1)
          }

          const entry = registry.get(message.protocol)
          if (!entry) {
            console.error(`Protocol ${message.protocol} not supported`)
            process.exit(1)
          }

          const protocol = await entry.createOfflineProtocol()
          const signed = await protocol.signTransactionWithSecretKey(payload.transaction, {
            type: 'priv',
            value: loaded.secretKey,
            format: 'hex'
          })

          const signedSerialized = 'serialized' in signed ? signed.serialized : JSON.stringify(signed)
          const responseMessage: IacMessage = {
            id: message.id,
            protocol: message.protocol,
            type: IACMessageType.TransactionSignResponse,
            payload: { transaction: signedSerialized, accountIdentifier: publicKey }
          }

          const serializedChunks = await serializeTransactionResponseForVersion(responseMessage, version)

          if (options.output) {
            const needsIndex = messages.length > 1 || serializedChunks.length > 1
            for (const [chunkIndex, chunk] of serializedChunks.entries()) {
              const outFile = needsIndex
                ? suffixOutputPath(options.output, messageIndex, chunkIndex)
                : options.output
              await renderQrToFile(chunk, outFile)
              console.error(`QR saved to ${outFile}`)
            }
          } else if (options.terminal) {
            for (const chunk of serializedChunks) {
              displayQrData(chunk, true)
              await renderQrToTerminal(chunk)
            }
          } else {
            for (const [chunkIndex, chunk] of serializedChunks.entries()) {
              const fallback =
                serializedChunks.length > 1
                  ? path.join(os.tmpdir(), `airgap-signed-${messageIndex}-${chunkIndex}-${Date.now()}.png`)
                  : undefined
              if (fallback) registerTempFile(fallback)
              await renderQrAuto(chunk, fallback)
            }
          }
          messageIndex++
        } else {
          console.error(`Unsupported message type: ${message.type}`)
        }
      }
    })

  await program.parseAsync(process.argv)
}

async function loadAccountSecret(store: GpgPasswordStore, record: SecretRecord): Promise<{ publicKey?: string; secretKey?: string; address?: string }> {
  if (record.type === 'raw') {
    const loaded = await store.loadSecret(record)
    return {
      publicKey: record.publicKey,
      secretKey: loaded.payload,
      address: record.address
    }
  }

  if (record.type === 'derived') {
    const loaded = await store.loadSecret(record)
    const parsed = JSON.parse(loaded.payload)
    const parent = await store.loadSecretByName(record.protocol, parsed.parent)
    if (!parent || parent.type !== 'mnemonic') {
      throw new Error(`Parent mnemonic ${parsed.parent} not found`)
    }
    const { secretKey, publicKey } = await deriveKeyPair(parent.payload, parsed.path)
    return { secretKey, publicKey, address: record.address }
  }

  if (record.type === 'mnemonic') {
    // Treat mnemonic itself as the account at index 0 of its base path
    const loaded = await store.loadSecret(record)
    const basePath = record.derivationPath || defaultBasePath(record.protocol)
    const path = `${basePath}/0`
    const { secretKey, publicKey } = await deriveKeyPair(loaded.payload, path)
    const address = await deriveAddress(record.protocol, publicKey)
    return { secretKey, publicKey, address }
  }

  return {}
}

async function findSecretByPublicKey(store: GpgPasswordStore, publicKey: string): Promise<SecretRecord | undefined> {
  const records = await store.listSecrets()
  const matches = records.filter((r) => r.publicKey === publicKey)
  if (matches.length === 0) {
    // Fallback: derive from mnemonic secrets to find a match, trying all
    // indices from 0 through the mnemonic's lastIndex.
    for (const r of records) {
      if (r.type !== 'mnemonic') continue
      try {
        const loaded = await loadAccountSecret(store, r)
        if (loaded.publicKey === publicKey) return r
      } catch {
        // ignore
      }
      // Try each index up to lastIndex
      const maxIndex = r.lastIndex ?? 0
      for (let i = 1; i <= maxIndex; i++) {
        try {
          const basePath = r.derivationPath || defaultBasePath(r.protocol)
          const { publicKey: derivedPub } = await deriveKeyPair(
            (await store.loadSecret(r)).payload,
            `${basePath}/${i}`
          )
          if (derivedPub === publicKey) return r
        } catch {
          // ignore
        }
      }
    }
    return undefined
  }
  if (matches.length === 1) return matches[0]
  return selectRecord(matches, 'Multiple secrets match this public key, select one:')
}

async function fingerprintForParent(store: GpgPasswordStore, protocol: string, parentName: string): Promise<string> {
  const parent = await store.loadSecretByName(protocol, parentName)
  if (!parent || parent.type !== 'mnemonic') {
    return '00000000'
  }
  return await fingerprintFromMnemonic(parent.payload)
}

function supportsHashAlgorithm(algo: string): boolean {
  try {
    crypto.createHash(algo)
    return true
  } catch {
    return false
  }
}

const RIPEMD160_ALGO = supportsHashAlgorithm('ripemd160') ? 'ripemd160' : 'rmd160'

function hash160(data: Buffer): Buffer {
  const sha256 = crypto.createHash('sha256').update(data).digest()
  return crypto.createHash(RIPEMD160_ALGO).update(sha256).digest()
}

function fingerprintFromPublicKey(publicKey: string): string {
  return hash160(Buffer.from(publicKey, 'hex')).toString('hex').slice(0, 8)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
