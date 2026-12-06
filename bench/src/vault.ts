// The vault: every file the agent must not see (hidden tests, the reference
// solution, the task list, the project readme, the test utilities), bundled
// and encrypted with AES-256-GCM. The key is generated per process and lives
// only in memory, so nothing on disk is readable while an agent runs; files
// are decrypted into the grader directory for the length of one grading and
// removed afterwards.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export type Bundle = Record<string, Buffer> // relative path → contents

export class VaultKey {
  readonly #key: Buffer
  constructor(key?: Buffer) {
    this.#key = key ?? crypto.randomBytes(32)
  }
  /** Only for tests. */
  static fromHex(hex: string) {
    return new VaultKey(Buffer.from(hex, 'hex'))
  }
  encrypt(plain: Buffer): Buffer {
    const iv = crypto.randomBytes(12)
    const c = crypto.createCipheriv('aes-256-gcm', this.#key, iv)
    const body = Buffer.concat([c.update(plain), c.final()])
    return Buffer.concat([Buffer.from('RSV1'), iv, c.getAuthTag(), body])
  }
  decrypt(blob: Buffer): Buffer {
    if (blob.subarray(0, 4).toString() !== 'RSV1') throw new Error('not a vault file')
    const iv = blob.subarray(4, 16)
    const tag = blob.subarray(16, 32)
    const d = crypto.createDecipheriv('aes-256-gcm', this.#key, iv)
    d.setAuthTag(tag)
    return Buffer.concat([d.update(blob.subarray(32)), d.final()])
  }
}

export function serialize(bundle: Bundle): Buffer {
  const obj: Record<string, string> = {}
  for (const [k, v] of Object.entries(bundle)) obj[k] = v.toString('base64')
  return Buffer.from(JSON.stringify(obj))
}

export function deserialize(buf: Buffer): Bundle {
  const obj = JSON.parse(buf.toString()) as Record<string, string>
  const out: Bundle = {}
  for (const [k, v] of Object.entries(obj)) out[k] = Buffer.from(v, 'base64')
  return out
}

export function writeVault(file: string, bundle: Bundle, key: VaultKey) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, key.encrypt(serialize(bundle)), { mode: 0o600 })
}

export function readVault(file: string, key: VaultKey): Bundle {
  return deserialize(key.decrypt(fs.readFileSync(file)))
}

/** Read a directory tree into a bundle, with paths prefixed by `prefix`. */
export function bundleDir(dir: string, prefix: string, bundle: Bundle = {}): Bundle {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    const rel = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      bundleDir(abs, rel, bundle)
    } else if (entry.isFile()) {
      bundle[rel] = fs.readFileSync(abs)
    }
  }
  return bundle
}

/** Write the bundle entries under `prefix` into `dest`, stripping the prefix. Returns the written top-level paths. */
export function extract(bundle: Bundle, prefix: string, dest: string): string[] {
  const p = prefix.endsWith('/') ? prefix : `${prefix}/`
  const written = new Set<string>()
  for (const [rel, data] of Object.entries(bundle)) {
    if (!(rel === prefix || rel.startsWith(p))) continue
    const sub = rel === prefix ? path.basename(rel) : rel.slice(p.length)
    const abs = path.join(dest, sub)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, data)
    written.add(path.join(dest, sub.split('/')[0]))
  }
  return [...written]
}
