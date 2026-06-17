#!/usr/bin/env node

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const COINLIB_ROOT = path.resolve(ROOT, '..', 'airgap-coin-lib')
const OUT = path.join(ROOT, 'dist-offline')

function copyRecursive(src, dest) {
  const stat = fs.lstatSync(src)
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(src)
    const resolved = path.isAbsolute(target) ? target : path.resolve(path.dirname(src), target)
    copyRecursive(resolved, dest)
  } else if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry))
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
}

function shouldKeep(srcPath, relativePath) {
  const basename = path.basename(relativePath)
  // Keep vendored runtime dependencies inside coinlib-core
  if (relativePath.includes('dependencies/src') || basename === 'dependencies') {
    return true
  }
  const excluded = [
    '.bin',
    'test',
    'tests',
    'docs',
    '.github',
    '.git',
    'src',
    'scripts',
    'tsconfig.json',
    'tslint.json',
    'readme.md',
    'package-lock.json',
    'yarn.lock'
  ]
  return !excluded.includes(basename)
}

function copyFiltered(src, dest) {
  const stat = fs.lstatSync(src)
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(src)
    const resolved = path.isAbsolute(target) ? target : path.resolve(path.dirname(src), target)
    copyFiltered(resolved, dest)
  } else if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const entry of fs.readdirSync(src)) {
      const relative = path.relative(ROOT, path.join(src, entry))
      if (shouldKeep(src, relative)) {
        copyFiltered(path.join(src, entry), path.join(dest, entry))
      }
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
}

function mergeNodeModules(target, source) {
  if (!fs.existsSync(source)) return
  fs.mkdirSync(target, { recursive: true })
  for (const entry of fs.readdirSync(source)) {
    const srcPath = path.join(source, entry)
    const destPath = path.join(target, entry)
    if (fs.existsSync(destPath)) {
      const stat = fs.lstatSync(srcPath)
      if (stat.isDirectory()) {
        mergeNodeModules(destPath, srcPath)
      }
      continue
    }
    copyRecursive(srcPath, destPath)
  }
}

function main() {
  if (fs.existsSync(OUT)) {
    fs.rmSync(OUT, { recursive: true, force: true })
  }

  fs.mkdirSync(OUT, { recursive: true })

  // Copy built CLI
  copyFiltered(path.join(ROOT, 'dist'), path.join(OUT, 'dist'))

  // Merge node_modules trees: CLI deps + coinlib monorepo deps
  mergeNodeModules(path.join(OUT, 'node_modules'), path.join(ROOT, 'node_modules'))
  mergeNodeModules(path.join(OUT, 'node_modules'), path.join(COINLIB_ROOT, 'node_modules'))

  // Copy package.json without scripts/devDependencies
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'))
  const minimalPkg = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    main: pkg.main,
    bin: pkg.bin,
    engines: pkg.engines,
    dependencies: pkg.dependencies
  }
  fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(minimalPkg, null, 2))

  // Create wrapper script that sets NODE_PATH automatically
  const wrapper = `#!/usr/bin/env bash
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
NODE_PATH="$SCRIPT_DIR/node_modules" node "$SCRIPT_DIR/dist/cli.js" "$@"
`
  fs.writeFileSync(path.join(OUT, 'airgap'), wrapper)
  fs.chmodSync(path.join(OUT, 'airgap'), 0o755)

  console.log(`Offline package created at ${OUT}`)
  console.log(`Run: ./airgap ...`)
}

main()
