# AirGap CLI Vault

A command-line AirGap Vault replacement for airgapped systems. It stores
mnemonic secrets, raw private keys, and derived HD accounts with GPG-backed
encryption, and signs transactions using the AirGap IAC QR-code protocol.

Written by Kimi K2.7 Code with human guidance.

## Features

- GPG encrypted secret storage (symmetric passphrase or asymmetric recipient)
- Standard BIP39/BIP32 key derivation (addresses match hardware wallets)
- BIP39 mnemonic generation and import
- Raw private key generation and import
- HD account derivation from mnemonic secrets
- AirGap sync QR generation for AirGap Wallet
- Ethereum transaction signing over AirGap IAC v2/v3
- USB camera QR scanning support
- Secret deletion with confirmation
- Single portable static Linux binary

## Requirements

- Linux with `gpg` installed
- Node.js 24 or later (for source builds)
- For camera scanning: `zbar-tools`, `fswebcam`, or a compatible webcam tool

## Build

### 1. Build the local dependency first

This CLI links against the local `airgap-coin-lib` monorepo packages, not npm.
Build that first:

```bash
cd ../airgap-coin-lib
npm install
npm run build
```

### 2. Build and run from JavaScript sources

```bash
cd airgap-cli
npm install
npm run build        # compile TypeScript to dist/
npm start            # run dist/cli.js
```

During development you can run directly through `ts-node`:

```bash
npm run dev -- --help
npm run dev -- init -p mypassphrase
```

`NODE_PATH` may be required when running locally because local `@airgap/*`
dependencies are symlinked outside `airgap-cli/node_modules`:

```bash
NODE_PATH=$(pwd)/node_modules npm start -- --help
```

### 3. Package as a single static binary

```bash
npm run package:binary
```

The resulting binary is:

```
dist-binary/airgap
```

It is statically linked and can be copied directly to the airgapped machine.

Verify it:

```bash
ldd dist-binary/airgap   # should report "not a dynamic executable"
./dist-binary/airgap --help
```

### 4. Package as an offline Node.js bundle

If you prefer not to use the single binary, you can create a portable
Node.js bundle that can be copied to the airgapped machine and run with
`./airgap`:

```bash
npm run package:offline
```

This creates `dist-offline/` containing:

```
dist-offline/
├── airgap            # wrapper shell script
├── package.json      # minimal package manifest
├── dist/             # compiled CLI sources
└── node_modules/     # merged dependencies
```

Copy the whole `dist-offline/` directory to the airgapped machine and run:

```bash
./dist-offline/airgap --help
```

This option requires Node.js 24+ on the target machine but avoids the large
single binary and `pkg` bytecode-generation warnings.

### Build scripts summary

| Script | What it does |
|--------|--------------|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run lint` | Run `tsc --noEmit` |
| `npm run dev` | Run `src/cli.ts` through `ts-node` |
| `npm start` | Run the compiled `dist/cli.js` |
| `npm run package:binary` | Build a single static Linux binary in `dist-binary/` |
| `npm run package:offline` | Build a portable Node.js bundle in `dist-offline/` |

## Secret storage

Secrets are organized like a password-store (`pass`) tree under the vault
directory (default `~/.airgap-cli`):

```
~/.airgap-cli/
├── eth/
│   ├── mywallet.gpg        # encrypted mnemonic
│   ├── mywallet.json       # metadata: type=mnemonic, base path, last index
│   ├── account0.gpg        # encrypted derived account reference
│   ├── account0.json       # metadata: type=derived, parent, path, pubkey
│   └── rawkey1.gpg         # encrypted raw private key
│   └── rawkey1.json        # metadata: type=raw, pubkey, address
└── btc/
    └── ...
```

### Secret types

- `mnemonic` — a BIP39 seed phrase. Stores the encrypted mnemonic, a base
derivation path (e.g. `m/44'/60'/0'/0`), and the last used address index.
- `derived` — a single HD account that references a parent mnemonic file by
name and a full derivation path. The `.gpg` file contains
`{"parent":"...","path":"..."}`.
- `raw` — a raw private key (32-byte hex). Stored directly in the `.gpg` file.

### Naming

Secrets are named with a user-provided value (`-n`) or a timestamp. If a name
collides, a suffix is appended automatically.

### What is encrypted

- The payload of every secret file (mnemonic, derived reference, or raw key)
is encrypted with GPG.
- Metadata `.json` files contain only public information: type, name, protocol,
derivation path, public key, address, and last used index. No private keys are
stored in metadata.

### Encryption modes

By default the CLI uses symmetric AES256 encryption with a passphrase supplied
by `-p` or the `AIRGAP_PASSPHRASE` environment variable. You can also use an
asymmetric GPG recipient:

```bash
airgap init -r KEY_ID
```

The recipient is persisted in `config.json` inside the vault directory, so
subsequent commands will use it automatically without repeating `-r`.

The GPG passphrase is never passed as a command-line argument; it is fed to
`gpg` via a pipe (`--passphrase-fd`) to avoid leaking it through `ps(1)`.

## Workflow with AirGap Wallet

This section describes a typical setup and usage flow between AirGap Wallet on a
smartphone and the AirGap CLI Vault on an airgapped computer.

### 1. Set up the vault on the airgapped machine

Initialize the encrypted store:

```bash
airgap init -p mypassphrase
```

Generate or import a secret. Mnemonic is recommended because you can derive
multiple accounts from it and back it up on paper:

```bash
airgap generate eth -p mypassphrase -n mywallet
```

Write down the generated mnemonic. It is shown once before being encrypted.

### 2. Derive an account to sync with AirGap Wallet

```bash
airgap add-account eth --parent mywallet -p mypassphrase -n account0
```

This creates a derived account under `eth/account0` and stores its public key
and derivation path. Repeat this command whenever you want a new address.

### 3. Sync the account to AirGap Wallet

On the airgapped machine, generate an AirGap `AccountShareResponse` QR:

```bash
airgap sync eth -n account0 -p mypassphrase
```

By default this renders the QR directly in the terminal. If the terminal is too
narrow, it falls back to a PNG file in `/tmp`. Use `--output` to save it to a
specific file:

```bash
airgap sync eth -n account0 -p mypassphrase --output account0-sync.png
```

Display the QR on the airgapped machine's screen. On the smartphone, open
AirGap Wallet and scan the QR to import the account. The phone now knows the
public key/address and can build transactions.

### 4. Create a transaction in AirGap Wallet

In AirGap Wallet, select the imported account and create a transaction. AirGap
Wallet will display a QR containing the unsigned transaction (an AirGap
`TransactionSignRequest`).

### 5. Sign the transaction on the airgapped machine

Transfer the QR to the airgapped machine. The easiest way is to use a USB camera:

```bash
airgap sign --camera -p mypassphrase
```

Point the camera at the QR shown on the phone. Once scanned, the CLI signs the
transaction and outputs the signed transaction QR.

If you saved the QR as an image file instead, use:

```bash
airgap sign --file tx.iac -p mypassphrase
```

Or pipe the IAC string:

```bash
cat tx.iac | airgap sign -p mypassphrase
```

The signed transaction QR is rendered in the terminal by default, or saved to a
PNG with `--output`:

```bash
airgap sign --file tx.iac -p mypassphrase --output signed.png
```

### 6. Broadcast from AirGap Wallet

Display the signed transaction QR on the airgapped machine's screen. In AirGap
Wallet, scan it to receive the signed transaction, then broadcast it to the
network.

### Summary of commands in a typical session

| Step | Command |
|------|---------|
| Initialize vault | `airgap init -p mypassphrase` |
| Create mnemonic | `airgap generate eth -p mypassphrase -n mywallet` |
| Derive account | `airgap add-account eth --parent mywallet -p mypassphrase -n account0` |
| Sync account QR | `airgap sync eth -n account0 -p mypassphrase` |
| Sign via camera | `airgap sign --camera -p mypassphrase` |
| Sign via file | `airgap sign --file tx.iac -p mypassphrase --output signed.png` |

### Using raw keys instead of a mnemonic

If you prefer to manage a single address without a mnemonic, generate a raw key:

```bash
airgap generate eth --raw -p mypassphrase -n rawkey1
```

You can also import an existing raw private key. The public key and address are
derived automatically:

```bash
airgap import eth 0x... --raw -p mypassphrase -n rawkey1
```

Then sync and sign with the same commands using `-n rawkey1`. Raw keys cannot
derive additional accounts.

## Usage

All commands support `-d <dir>` for a custom vault directory. If `-d` is not
provided, the CLI uses the value of the `AIRGAP_CLI_STORAGE_PATH` environment
variable, or falls back to `~/.airgap-cli`.

```bash
export AIRGAP_CLI_STORAGE_PATH=/mnt/secure/airgap-vault
airgap init -p mypassphrase
```

All commands also support `-p <passphrase>` or `AIRGAP_PASSPHRASE` for GPG
symmetric encryption.

### Initialize the vault

```bash
airgap init -p mypassphrase
```

### Generate a mnemonic

```bash
airgap generate eth -p mypassphrase -n mywallet
```

Use `--path` to set a non-default base derivation path (defaults to AirGap's
path for the protocol). Use `--raw` to generate a raw private key instead.

### Generate a raw private key

```bash
airgap generate eth --raw -p mypassphrase -n rawkey1
```

### Import a mnemonic

```bash
airgap import eth "abandon abandon ..." -p mypassphrase -n mywallet
```

### Import a raw private key

```bash
airgap import eth 0x... --raw -p mypassphrase -n rawkey1
```

The public key and address are auto-derived from the private key. You can
override them with `--public-key` and `--address` if needed (e.g. for
protocols the CLI doesn't natively support).

### Derive an account from a mnemonic

```bash
airgap add-account eth --parent mywallet -p mypassphrase
```

Without `--path`, the next unused index under the parent's base path is used.
The parent metadata is updated so repeated calls create new accounts.

Use `--path` for an explicit derivation path:

```bash
airgap add-account eth --parent mywallet --path "m/44'/60'/0'/0/5" -p mypassphrase
```

### List secrets

```bash
airgap list -p mypassphrase
airgap list --protocol eth -p mypassphrase
```

### Delete a secret

```bash
airgap delete eth -n mywallet -p mypassphrase
```

Deletion requires interactive confirmation (`y/N`). If multiple secrets match,
you will be prompted to select one. This removes both the encrypted `.gpg` file
and the `.json` metadata.

### Generate an AirGap sync QR

By default the CLI tries to render the QR directly in the terminal. If the
terminal is too narrow, it automatically falls back to a PNG file in `/tmp`.

```bash
airgap sync eth -n account0 -p mypassphrase
```

Save it to a PNG file:

```bash
airgap sync eth -n account0 -p mypassphrase --output sync.png
```

Force terminal rendering:

```bash
airgap sync eth -n account0 -p mypassphrase --terminal
```

When stdout is not a TTY (e.g. piped), the raw IAC string is printed instead.

This produces a v3 `AccountShareResponse` IAC QR that AirGap Wallet can import.

### Sign a transaction from a file

By default the CLI tries to render the signed QR in the terminal and falls back
to a PNG if the terminal is too narrow.

```bash
airgap sign --file tx.iac -p mypassphrase
```

Save the signed QR to a PNG file:

```bash
airgap sign --file tx.iac -p mypassphrase --output signed.png
```

### Sign a transaction from stdin

```bash
cat tx.iac | airgap sign -p mypassphrase --output signed.png
```

Piping outputs the raw signed IAC string(s) to stdout unless `--terminal` or `--output` is used.

### Sign from a USB camera QR

```bash
airgap sign --camera -p mypassphrase
```

Camera options:

- `--camera-device <path>` — use a specific `/dev/video*` device
- `--camera-timeout <ms>` — scan timeout (default: 60000)
- `--camera-warmup <ms>` — warmup delay before capturing (default: 1500)
- `--camera-retries <n>` — max capture attempts, 0 for unlimited (default: 0)

```bash
airgap sign --camera --camera-timeout 120000 --camera-warmup 3000 -p mypassphrase
```

The scanner tries `zbarcam` first, then `fswebcam` + `zbarimg`, then `fswebcam` + `jsqr`. It cycles through resolutions and retries until a QR code is found or the timeout expires.

## Supported protocols

- `eth` — Ethereum
- `btc`, `btc_segwit`, `btc_taproot` — Bitcoin variants

## Notes

- The binary embeds Node.js 24 (static) via `@yao-pkg/pkg`.
- The build is performed natively on CachyOS; no Docker is required.
- Some packaging warnings are expected and do not affect runtime.
