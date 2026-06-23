import { generateMnemonic, importMnemonic } from '../src/crypto/mnemonic'
import * as bip39 from 'bip39'
import * as assert from 'assert'

let passed = 0
let failed = 0

function run(name: string, fn: () => void | Promise<void>): void {
  const exec = async () => {
    try {
      await fn()
      passed++
      console.log(`  \u2713 ${name}`)
    } catch (err) {
      failed++
      console.error(`  \u2717 ${name}`)
      console.error(`    ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  hooks.push(exec)
}

const hooks: Array<() => Promise<void>> = []

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

run('mnemonicToSeedSync matches BIP39 standard', async () => {
  const { mnemonicToSeedSync } = await import('../src/crypto/mnemonic')
  const ourSeed = mnemonicToSeedSync(TEST_MNEMONIC).toString('hex')
  const refSeed = bip39.mnemonicToSeedSync(TEST_MNEMONIC).toString('hex')
  assert.strictEqual(ourSeed, refSeed)
})

run('mnemonicToSeedSync with passphrase matches BIP39 standard', async () => {
  const { mnemonicToSeedSync } = await import('../src/crypto/mnemonic')
  const ourSeed = mnemonicToSeedSync(TEST_MNEMONIC, 'TREZOR').toString('hex')
  const refSeed = bip39.mnemonicToSeedSync(TEST_MNEMONIC, 'TREZOR').toString('hex')
  assert.strictEqual(ourSeed, refSeed)
})

run('fingerprintFromMnemonic matches BIP32 test vector (73c5da0a)', async () => {
  const { fingerprintFromMnemonic } = await import('../src/crypto/mnemonic')
  const fp = await fingerprintFromMnemonic(TEST_MNEMONIC)
  assert.strictEqual(fp, '73c5da0a')
})

run('deriveKeyPair produces correct ETH address at m/44/60/0/0/0', async () => {
  const { deriveKeyPair } = await import('../src/crypto/mnemonic')
  const { publicKey } = await deriveKeyPair(TEST_MNEMONIC, "m/44'/60'/0'/0/0")
  assert.strictEqual(publicKey, '0237b0bb7a8288d38ed49a524b5dc98cff3eb5ca824c9f9dc0dfdb3d9cd600f299')
})

run('generateMnemonic produces correct word count (12)', async () => {
  const { mnemonic } = await generateMnemonic(12)
  assert.strictEqual(mnemonic.split(' ').length, 12)
})

run('generateMnemonic produces correct word count (24)', async () => {
  const { mnemonic } = await generateMnemonic(24)
  assert.strictEqual(mnemonic.split(' ').length, 24)
})

run('generateMnemonic with extraEntropy respects word count (12)', async () => {
  const extra = Buffer.alloc(16, 0xff)
  const { mnemonic } = await generateMnemonic(12, extra)
  assert.strictEqual(mnemonic.split(' ').length, 12)
})

run('generateMnemonic with extraEntropy respects word count (24)', async () => {
  const extra = Buffer.alloc(32, 0xaa)
  const { mnemonic } = await generateMnemonic(24, extra)
  assert.strictEqual(mnemonic.split(' ').length, 24)
})

run('generateMnemonic produces valid BIP39 mnemonic', async () => {
  const { mnemonic } = await generateMnemonic(24)
  assert.ok(bip39.validateMnemonic(mnemonic), 'Generated mnemonic is invalid')
})

run('importMnemonic rejects invalid mnemonic', async () => {
  await assert.rejects(() => importMnemonic('not a valid mnemonic at all'))
})

run('importMnemonic accepts valid mnemonic', async () => {
  const result = await importMnemonic(TEST_MNEMONIC)
  assert.strictEqual(result.mnemonic, TEST_MNEMONIC)
})

run('deriveRawPublicKey produces correct key', async () => {
  const { deriveRawPublicKey } = await import('../src/crypto/mnemonic')
  const privKey = '1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727'
  const pubKey = deriveRawPublicKey(privKey)
  assert.strictEqual(pubKey, '0237b0bb7a8288d38ed49a524b5dc98cff3eb5ca824c9f9dc0dfdb3d9cd600f299')
})

async function main(): Promise<void> {
  console.log('\nCrypto tests:\n')
  for (const hook of hooks) {
    await hook()
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
