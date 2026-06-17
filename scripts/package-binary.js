#!/usr/bin/env node

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'dist-binary')

function copyRecursive(src, dest) {
  const stat = fs.statSync(src)
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry))
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
}

function mergeNodeModules(targetRoot, sourceRoot) {
  if (!fs.existsSync(sourceRoot)) return
  for (const entry of fs.readdirSync(sourceRoot)) {
    const srcPath = path.join(sourceRoot, entry)
    const destPath = path.join(targetRoot, entry)
    const srcStat = fs.lstatSync(srcPath)
    if (!srcStat.isDirectory()) continue
    if (fs.existsSync(destPath)) {
      const destStat = fs.lstatSync(destPath)
      if (destStat.isDirectory()) {
        mergeNodeModules(destPath, srcPath)
      }
      continue
    }
    copyRecursive(srcPath, destPath)
  }
}

function main() {
  if (!fs.existsSync(OUT_DIR)) {
    fs.mkdirSync(OUT_DIR, { recursive: true })
  }

  // Build TypeScript first
  console.log('Building TypeScript...')
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' })

  // pkg does not reliably package symlinked monorepo dependencies. Replace
  // node_modules/@airgap symlinks with real copies so the files are included.
  console.log('Dereferencing @airgap symlinks for packaging...')
  const airgapDir = path.join(ROOT, 'node_modules', '@airgap')
  if (fs.existsSync(airgapDir)) {
    for (const entry of fs.readdirSync(airgapDir)) {
      const linkPath = path.join(airgapDir, entry)
      const stat = fs.lstatSync(linkPath)
      if (stat.isSymbolicLink()) {
        const target = fs.realpathSync(linkPath)
        const tmpPath = `${linkPath}.tmp`
        fs.rmSync(linkPath)
        copyRecursive(target, tmpPath)
        fs.renameSync(tmpPath, linkPath)
      }
    }
  }

  // Some dependencies of @airgap/* packages live in airgap-coin-lib's root
  // node_modules and are not hoisted into this project. Merge them so pkg
  // includes them.
  const coinlibNodeModules = path.resolve(ROOT, '..', 'airgap-coin-lib', 'node_modules')
  if (fs.existsSync(coinlibNodeModules)) {
    console.log('Missing dependencies from airgap-coin-lib node_modules...')
    mergeNodeModules(path.join(ROOT, 'node_modules'), coinlibNodeModules)
  }

  // Run pkg (provided by @yao-pkg/pkg)
  console.log('Packaging binary...')
  const output = path.join(OUT_DIR, 'airgap')
  const pkgBin = path.join(ROOT, 'node_modules', '.bin', 'pkg')
  execSync(`"${pkgBin}" . --options "no-warnings" -o "${output}"`, { cwd: ROOT, stdio: 'inherit' })

  fs.chmodSync(output, 0o755)
  console.log(`\nBinary created: ${output}`)
  console.log(`Test with: ${output} --help`)
}

main()
