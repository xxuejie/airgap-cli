import { derive } from '@airgap/crypto'
import { CryptoConfiguration } from '@airgap/module-kit'
import * as bip39 from 'bip39'
import { createHash, randomBytes } from 'crypto'
import * as secp256k1 from 'secp256k1'

function supportsHashAlgorithm(algo: string): boolean {
  try {
    createHash(algo)
    return true
  } catch {
    return false
  }
}

const RIPEMD160_ALGO = supportsHashAlgorithm('ripemd160') ? 'ripemd160' : 'rmd160'

export interface GeneratedSecret {
  mnemonic: string
  fingerprint: string
}

export interface RawKeyPair {
  secretKey: string
  publicKey: string
}

export async function generateMnemonic(wordCount: 12 | 15 | 18 | 21 | 24 = 24, extraEntropy?: Buffer): Promise<GeneratedSecret> {
  const strength = (wordCount / 3) * 32
  const random = randomBytes(strength / 8)
  const entropy = extraEntropy ? mixEntropy(random, extraEntropy) : random
  const mnemonic = bip39.entropyToMnemonic(entropy.toString('hex'))
  return {
    mnemonic,
    fingerprint: await fingerprintFromMnemonic(mnemonic)
  }
}

export async function importMnemonic(mnemonic: string): Promise<GeneratedSecret> {
  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error('Invalid mnemonic')
  }
  return {
    mnemonic,
    fingerprint: await fingerprintFromMnemonic(mnemonic)
  }
}

export async function fingerprintFromMnemonic(mnemonic: string): Promise<string> {
  const seed = mnemonicToSeedSync(mnemonic)
  const config: CryptoConfiguration = { algorithm: 'secp256k1', secretType: 'secret' }
  const derivative = await derive(config, seed)
  if (!derivative.publicKey) {
    throw new Error('Failed to derive master public key for fingerprint')
  }
  const publicKey = Buffer.from(derivative.publicKey, 'hex')
  const sha256 = createHash('sha256').update(publicKey).digest()
  const hash = createHash(RIPEMD160_ALGO).update(sha256).digest()
  return hash.toString('hex').slice(0, 8)
}

export function mixEntropy(a: Buffer, b: Buffer): Buffer {
  const length = Math.max(a.length, b.length)
  const out = Buffer.alloc(length)
  for (let i = 0; i < length; i++) {
    out[i] = (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  // Hash and truncate to the length of `a` (the sized random entropy), so the
  // resulting entropy matches the requested word count.
  const hashed = createHash('sha256').update(out).digest()
  return hashed.slice(0, a.length)
}

export function mnemonicToSeedSync(mnemonic: string, password: string = ''): Buffer {
  // BIP39 standard: PBKDF2-HMAC-SHA512 with 2048 iterations, using the mnemonic
  // phrase (UTF-8 NFKD) as the password and "mnemonic"+password as the salt.
  return bip39.mnemonicToSeedSync(mnemonic, password)
}

export async function deriveKeyPair(mnemonic: string, derivationPath: string): Promise<{ secretKey: string; publicKey: string }> {
  const seed = mnemonicToSeedSync(mnemonic)
  const config: CryptoConfiguration = { algorithm: 'secp256k1', secretType: 'secret' }
  const derivative = await derive(config, seed, derivationPath)
  if (!derivative.secretKey || !derivative.publicKey) {
    throw new Error('Failed to derive key pair')
  }
  return { secretKey: derivative.secretKey, publicKey: derivative.publicKey }
}

export function generateRawKeyPair(): RawKeyPair {
  let privateKey: Buffer
  do {
    privateKey = randomBytes(32)
  } while (!secp256k1.privateKeyVerify(privateKey))
  const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, true))
  return {
    secretKey: privateKey.toString('hex'),
    publicKey: publicKey.toString('hex')
  }
}

export function deriveRawPublicKey(secretKeyHex: string): string {
  const privateKey = Buffer.from(secretKeyHex.replace(/^0x/, ''), 'hex')
  if (!secp256k1.privateKeyVerify(privateKey)) {
    throw new Error('Invalid private key')
  }
  const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, true))
  return publicKey.toString('hex')
}
