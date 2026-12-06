// Download Web-Bench at the pinned commit, split one project into a public
// skeleton (what the agent may see) and an encrypted vault (what it may not),
// and leave no plaintext of the secret part on disk.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { CACHE_DIR, SECRET_PROJECT_PATHS, VISIBLE_ROOT_FILES, WEB_BENCH } from './config.js'
import { lockedVersions, pinPackageJson, type PackageJson } from './lockfile.js'
import { bundleDir, writeVault, type Bundle, type VaultKey } from './vault.js'

export interface FetchedProject {
  project: string
  publicDir: string // skeleton: visible root files + src-init + pinned package.json
  vaultFile: string
  tarballSha256: string
  commit: string
}

export const publicDirFor = (project: string) => path.join(CACHE_DIR, 'public', project)
export const vaultFileFor = (project: string) => path.join(CACHE_DIR, 'vault', `${project}.enc`)

export async function fetchProject(project: string, key: VaultKey, log = console.log): Promise<FetchedProject> {
  const url = `https://codeload.github.com/${WEB_BENCH.repo}/tar.gz/${WEB_BENCH.commit}`
  log(`fetch ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`download failed: ${res.status}`)
  const tarball = Buffer.from(await res.arrayBuffer())
  const tarballSha256 = crypto.createHash('sha256').update(tarball).digest('hex')

  const tmp = fs.mkdtempSync(path.join(CACHE_DIR, 'extract-'))
  try {
    const r = spawnSync('tar', ['-xz', '-C', tmp], { input: tarball })
    if (r.status !== 0) throw new Error(`tar failed: ${r.stderr}`)
    const top = fs.readdirSync(tmp)
    const expected = `web-bench-${WEB_BENCH.commit}`
    if (top.length !== 1 || top[0] !== expected) {
      throw new Error(`unexpected archive root ${top.join(',')}, wanted ${expected} (commit mismatch)`)
    }
    const root = path.join(tmp, top[0])
    const projDir = path.join(root, 'projects', project)
    if (!fs.existsSync(projDir)) throw new Error(`no project ${project}`)

    const lock = fs.readFileSync(path.join(root, 'common/config/rush/pnpm-lock.yaml'), 'utf8')
    const pins = lockedVersions(lock, project)
    const pkg = JSON.parse(fs.readFileSync(path.join(projDir, 'package.json'), 'utf8')) as PackageJson

    // Public skeleton.
    const pub = publicDirFor(project)
    fs.rmSync(pub, { recursive: true, force: true })
    fs.mkdirSync(pub, { recursive: true })
    for (const f of VISIBLE_ROOT_FILES) {
      const src = path.join(projDir, f)
      if (fs.existsSync(src)) fs.cpSync(src, path.join(pub, f), { recursive: true })
    }
    fs.cpSync(path.join(projDir, 'src-init'), path.join(pub, 'src-init'), { recursive: true })
    const evalignore = path.join(projDir, '.evalignore')
    if (fs.existsSync(evalignore)) fs.copyFileSync(evalignore, path.join(pub, '.evalignore'))
    fs.writeFileSync(path.join(pub, 'package.json'), JSON.stringify(pinPackageJson(pkg, pins), null, 2) + '\n')
    fs.writeFileSync(path.join(pub, 'pins.json'), JSON.stringify(pins, null, 2) + '\n')

    // Vault.
    const bundle: Bundle = {}
    for (const p of SECRET_PROJECT_PATHS) {
      const abs = path.join(projDir, p)
      if (!fs.existsSync(abs)) continue
      if (fs.statSync(abs).isDirectory()) bundleDir(abs, `project/${p}`, bundle)
      else bundle[`project/${p}`] = fs.readFileSync(abs)
    }
    for (const lib of ['test-util', 'shop-test-util']) {
      const abs = path.join(root, 'libraries', lib)
      if (fs.existsSync(abs)) bundleDir(abs, `libs/${lib}`, bundle)
    }
    const vaultFile = vaultFileFor(project)
    writeVault(vaultFile, bundle, key)
    log(`vault ${vaultFile}: ${Object.keys(bundle).length} files encrypted`)

    return { project, publicDir: pub, vaultFile, tarballSha256, commit: WEB_BENCH.commit }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
