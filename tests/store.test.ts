import { GpgPasswordStore, SecretRecord } from '../src/store/gpg-store'
import * as assert from 'assert'
import * as os from 'os'
import * as path from 'path'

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

function makeTmpStore(): { store: GpgPasswordStore; dir: string } {
  const dir = path.join(os.tmpdir(), `airgap-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const store = new GpgPasswordStore({ storeDir: dir, passphrase: 'test-pass' })
  return { store, dir }
}

const mnemonicRecord: SecretRecord = {
  type: 'mnemonic',
  name: 'test-wallet',
  protocol: 'eth',
  createdAt: new Date().toISOString(),
  derivationPath: "m/44'/60'/0'/0",
  lastIndex: -1
}

run('encrypt/decrypt round-trip (symmetric)', async () => {
  const { store } = makeTmpStore()
  await store.init()
  const payload = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  await store.saveSecret(mnemonicRecord, payload)
  const loaded = await store.loadSecret(mnemonicRecord)
  assert.strictEqual(loaded.payload, payload)
})

run('listSecrets returns saved records', async () => {
  const { store } = makeTmpStore()
  await store.init()
  await store.saveSecret(mnemonicRecord, 'test mnemonic')
  const secrets = await store.listSecrets('eth')
  assert.strictEqual(secrets.length, 1)
  assert.strictEqual(secrets[0].name, 'test-wallet')
  assert.strictEqual(secrets[0].type, 'mnemonic')
})

run('listSecrets filters by protocol', async () => {
  const { store } = makeTmpStore()
  await store.init()
  await store.saveSecret(mnemonicRecord, 'eth mnemonic')
  const btcRecord: SecretRecord = { ...mnemonicRecord, name: 'btc-wallet', protocol: 'btc' }
  await store.saveSecret(btcRecord, 'btc mnemonic')
  const ethSecrets = await store.listSecrets('eth')
  assert.strictEqual(ethSecrets.length, 1)
  const allSecrets = await store.listSecrets()
  assert.strictEqual(allSecrets.length, 2)
})

run('deleteSecret removes both files', async () => {
  const { store } = makeTmpStore()
  await store.init()
  await store.saveSecret(mnemonicRecord, 'to be deleted')
  await store.deleteSecret(mnemonicRecord)
  const secrets = await store.listSecrets('eth')
  assert.strictEqual(secrets.length, 0)
})

run('updateSecret persists metadata changes', async () => {
  const { store } = makeTmpStore()
  await store.init()
  await store.saveSecret(mnemonicRecord, 'mnemonic')
  const record = await store.findSecret('eth', 'test-wallet')
  assert.ok(record)
  record!.lastIndex = 5
  await store.updateSecret(record!)
  const updated = await store.findSecret('eth', 'test-wallet')
  assert.strictEqual(updated!.lastIndex, 5)
})

run('wrong passphrase fails to decrypt', async () => {
  const dir = path.join(os.tmpdir(), `airgap-wrong-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const store = new GpgPasswordStore({ storeDir: dir, passphrase: 'correct' })
  await store.init()
  await store.saveSecret(mnemonicRecord, 'secret data')
  const wrongStore = new GpgPasswordStore({ storeDir: dir, passphrase: 'wrong' })
  await assert.rejects(() => wrongStore.loadSecret(mnemonicRecord))
})

run('uniqueName avoids collision', async () => {
  const { store } = makeTmpStore()
  await store.init()
  await store.saveSecret(mnemonicRecord, 'first')
  const name = await store.uniqueName('eth', 'test-wallet')
  assert.notStrictEqual(name, 'test-wallet')
})

async function main(): Promise<void> {
  console.log('\nStore tests:\n')
  for (const hook of hooks) {
    await hook()
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
