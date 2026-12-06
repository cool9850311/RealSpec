// Read the versions Web-Bench's rush/pnpm lockfile resolved for one project's
// direct dependencies, so the harness installs exactly what the benchmark
// was built against (npm would otherwise pick newer versions that conflict).

export function lockedVersions(lockText: string, project: string): Record<string, string> {
  const lines = lockText.split('\n')
  const header = `  ../../projects/${project}:`
  const start = lines.indexOf(header)
  if (start < 0) throw new Error(`project ${project} not found in lockfile`)
  const pins: Record<string, string> = {}
  let name: string | undefined
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line) || /^\S/.test(line)) break
    const dep = /^ {6}'?([^':]+)'?:\s*$/.exec(line)
    if (dep) {
      name = dep[1]
      continue
    }
    const ver = /^ {8}version: ([^(\s]+)/.exec(line)
    if (ver && name) pins[name] = ver[1]
  }
  return pins
}

export interface PackageJson {
  name?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  [k: string]: unknown
}

/** Replace ranges with locked versions; links (workspace packages) are left for the caller. */
export function pinPackageJson(pkg: PackageJson, pins: Record<string, string>): PackageJson {
  const out: PackageJson = JSON.parse(JSON.stringify(pkg))
  for (const sec of ['dependencies', 'devDependencies'] as const) {
    const deps = out[sec]
    if (!deps) continue
    for (const k of Object.keys(deps)) {
      const v = pins[k]
      if (v && !v.startsWith('link:')) deps[k] = v
    }
  }
  return out
}
