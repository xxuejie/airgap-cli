import { derive } from '@airgap/crypto'
import { CryptoConfiguration } from '@airgap/module-kit'
import * as bip39 from 'bip39'
import { createHash, randomBytes, pbkdf2Sync } from 'crypto'
import * as secp256k1 from 'secp256k1'

export interface GeneratedSecret {
  mnemonic: string
  fingerprint: string
}

export interface RawKeyPair {
  secretKey: string
  publicKey: string
}

export function generateMnemonic(wordCount: 12 | 15 | 18 | 21 | 24 = 24, extraEntropy?: Buffer): GeneratedSecret {
  const strength = (wordCount / 3) * 32
  const random = randomBytes(strength / 8)
  const entropy = extraEntropy ? mixEntropy(random, extraEntropy) : random
  const mnemonic = bip39.entropyToMnemonic(entropy.toString('hex'))
  return {
    mnemonic,
    fingerprint: fingerprintFromMnemonic(mnemonic)
  }
}

export function importMnemonic(mnemonic: string): GeneratedSecret {
  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error('Invalid mnemonic')
  }
  return {
    mnemonic,
    fingerprint: fingerprintFromMnemonic(mnemonic)
  }
}

export function fingerprintFromMnemonic(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic)
  const hash = createHash('sha256').update(seed).digest('hex')
  return hash.slice(0, 8)
}

export function mixEntropy(a: Buffer, b: Buffer): Buffer {
  const length = Math.max(a.length, b.length)
  const out = Buffer.alloc(length)
  for (let i = 0; i < length; i++) {
    out[i] = (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  return createHash('sha256').update(out).digest()
}

export function mnemonicToSeedSync(mnemonic: string, password: string = ''): Buffer {
  // BIP39 standard: PBKDF2-HMAC-SHA512 with 2048 iterations
  return pbkdf2Sync(bip39.mnemonicToEntropy(mnemonic), `mnemonic${password}`, 2048, 64, 'sha512')
}

export async function deriveKeyPair(mnemonic: string, derivationPath: string): Promise<{ secretKey: string; publicKey: string }> {
  const seed = mnemonicToSeedSync(mnemonic)
  const config: CryptoConfiguration = { algorithm: 'secp256k1', secretType: 'secret' }
  const derivative = await derive(config, seed, derivationPath)
  if (!derivative.secretKey || !derivative.publicKey) {
    throw new Error('Failed to derive key pair')
  }
  const secretKey = Buffer.from(derivative.secretKey, 'hex').toString('hex')
  const publicKey = Buffer.from(derivative.publicKey, 'hex').toString('hex')
  return { secretKey, publicKey }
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
