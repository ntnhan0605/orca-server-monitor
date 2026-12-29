// The hosts the picker offers: concrete names in ~/.ssh/config plus the default target. Only
// config text and `ssh -G` output are read; nothing is contacted.
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveSsh, type Run } from './collect.ts'
import type { SshConfig } from './parse-local.ts'
import type { HostEntry } from './protocol.ts'
import { isValidTarget } from './target.ts'

export type ConfigFiles = {
  home: string
  /** Null when the file cannot be read. */
  read(path: string): Promise<string | null>
  /** Names in a folder; empty when it cannot be read. */
  list(folder: string): Promise<string[]>
}

export const configFiles: ConfigFiles = {
  home: homedir(),
  read: (path) => readFile(path, 'utf8').catch(() => null),
  list: (folder) => readdir(folder).catch(() => [])
}

const MAX_DEPTH = 16
const MAX_HOSTS = 100

function words(text: string): string[] {
  const found = [...text.matchAll(/"([^"]*)"|([^\s"]+)/g)].map((m) => m[1] ?? m[2]!)
  const comment = found.findIndex((word) => word.startsWith('#'))
  return comment < 0 ? found : found.slice(0, comment)
}

function globPattern(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
}

/** Files an Include names: "~/x", an absolute path or one relative to ~/.ssh, with * and ?. */
async function includePaths(pattern: string, files: ConfigFiles): Promise<string[]> {
  const path = pattern.startsWith('~/')
    ? join(files.home, pattern.slice(2))
    : pattern.startsWith('/')
      ? pattern
      : join(files.home, '.ssh', pattern)
  let found = ['/']
  for (const segment of path.split('/').filter(Boolean)) {
    if (!/[*?]/.test(segment)) {
      found = found.map((folder) => join(folder, segment))
      continue
    }
    const matches = globPattern(segment)
    const lists = await Promise.all(
      found.map(async (folder) =>
        (await files.list(folder))
          .filter((name) => matches.test(name) && (segment.startsWith('.') || name[0] !== '.'))
          .sort()
          .map((name) => join(folder, name))
      )
    )
    found = lists.flat()
  }
  return found
}

/** Concrete names from Host lines, in file order; wildcard and negated patterns are skipped. */
export async function configHosts(files: ConfigFiles): Promise<string[]> {
  const hosts = new Set<string>()
  const visit = async (path: string, open: readonly string[]): Promise<void> => {
    if (open.length >= MAX_DEPTH || open.includes(path)) return
    for (const line of ((await files.read(path)) ?? '').split(/\r?\n/)) {
      const match = /^\s*(host|include)(?:\s*=\s*|\s+)(.+)$/i.exec(line)
      if (!match) continue
      for (const word of words(match[2]!)) {
        if (match[1]!.toLowerCase() === 'host') {
          if (!/[*?!]/.test(word) && isValidTarget(word)) hosts.add(word)
        } else {
          for (const next of await includePaths(word, files)) await visit(next, [...open, path])
        }
      }
    }
  }
  await visit(join(files.home, '.ssh', 'config'), [])
  return [...hosts].slice(0, MAX_HOSTS)
}

const GIT_HOST =
  /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|gitea\.com|dev\.azure\.com|visualstudio\.com|sr\.ht)$/

const isGitOnly = (config: SshConfig) => config.user === 'git' || GIT_HOST.test(config.host)
const isAddress = (name: string) => name.includes('@') || /^[\d.]+$|:/.test(name)

/** Merges names that reach the same user, host and port; the default target comes first. */
export function mergeHosts(
  base: string,
  resolved: readonly { name: string; config: SshConfig | null }[]
): HostEntry[] {
  const entries = new Map<string, HostEntry>()
  for (const { name, config } of resolved) {
    if (name !== base && (!config || isGitOnly(config))) continue
    const id = config ? `${config.user}|${config.host}|${config.port}` : name
    const entry = entries.get(id)
    if (entry) {
      entry.names.push(name)
      continue
    }
    const port = config && config.port !== 22 ? `:${config.port}` : ''
    const address = config ? `${config.user}@${config.host}${port}` : name
    entries.set(id, { target: name, label: address, address, names: [name] })
  }
  for (const entry of entries.values()) {
    const friendly = entry.names.find((name) => !isAddress(name))
    if (friendly) entry.label = friendly
    // Connect by the default target as written, else by the name the config gives the host.
    entry.target = entry.names.includes(base) ? base : (friendly ?? entry.names[0]!)
  }
  return [...entries.values()]
}

/** `typed` is a target the person entered, listed too (and merged) while it is selected. */
export async function listHosts(
  run: Run,
  base: string,
  typed: string | null,
  files: ConfigFiles = configFiles
): Promise<HostEntry[]> {
  const names = [...new Set([base, ...(await configHosts(files)), ...(typed ? [typed] : [])])].filter(Boolean)
  const resolved: { name: string; config: SshConfig | null }[] = []
  for (let at = 0; at < names.length; at += 8) {
    const batch = names.slice(at, at + 8).map(async (name) => ({
      name,
      config: isValidTarget(name) ? await resolveSsh(run, ['--', name]) : null
    }))
    resolved.push(...(await Promise.all(batch)))
  }
  return mergeHosts(base, resolved)
}
