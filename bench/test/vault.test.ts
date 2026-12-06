import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleDir, extract, readVault, VaultKey, writeVault } from '../src/vault.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'))

describe('vault', () => {
  it('round-trips byte for byte with the same key', () => {
    const d = tmp()
    const file = path.join(d, 'v.enc')
    const bundle = { 'project/test/task-1.spec.js': Buffer.from('SECRET'), 'libs/a/b.bin': Buffer.from([0, 255, 7]) }
    const key = new VaultKey()
    writeVault(file, bundle, key)
    expect(fs.readFileSync(file).includes(Buffer.from('SECRET'))).toBe(false)
    const back = readVault(file, key)
    expect(back['project/test/task-1.spec.js'].toString()).toBe('SECRET')
    expect([...back['libs/a/b.bin']]).toEqual([0, 255, 7])
  })

  it('refuses a wrong key and writes nothing', () => {
    const d = tmp()
    const file = path.join(d, 'v.enc')
    writeVault(file, { a: Buffer.from('x') }, new VaultKey())
    expect(() => readVault(file, new VaultKey())).toThrow()
  })

  it('bundles a tree and extracts one prefix', () => {
    const src = tmp()
    fs.mkdirSync(path.join(src, 'test'), { recursive: true })
    fs.writeFileSync(path.join(src, 'test', 'task-1.spec.js'), 'one')
    fs.mkdirSync(path.join(src, 'node_modules', 'x'), { recursive: true })
    fs.writeFileSync(path.join(src, 'node_modules', 'x', 'i.js'), 'skip')
    const b = bundleDir(src, 'project')
    expect(Object.keys(b)).toEqual(['project/test/task-1.spec.js'])
    const dest = tmp()
    expect(extract(b, 'project/test', path.join(dest, 'test'))).toEqual([path.join(dest, 'test', 'task-1.spec.js')])
    expect(fs.readFileSync(path.join(dest, 'test', 'task-1.spec.js'), 'utf8')).toBe('one')
  })
})
