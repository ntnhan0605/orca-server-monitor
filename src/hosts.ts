// The hosts the picker offers: concrete names in ~/.ssh/config plus the default target. Only
// config text and `ssh -G` output are read; nothing is contacted.
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Run } from './collect.ts'
import { jumpServer, resolveSsh, serverId } from './identity.ts'
import type { SshConfig } from './parse-local.ts'
import type { HostEntry } from './protocol.ts'
import { isPlainTarget, isVm, parseTarget, routeArgs, type Vm } from './target.ts'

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
          if (!/[*?!]/.test(word) && isPlainTarget(word)) hosts.add(word)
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

type Resolved = {
  target: string
  /** The saved VM's short name. */
  name: string | null
  config: SshConfig | null
  /** The server and the way there; the user is part of an entry too. */
  server: string
  jump: string | null
}

/** Merges names that reach the same user and server; the default target comes first. */
function mergeHosts(base: string, resolved: readonly Resolved[]): HostEntry[] {
  type Draft = HostEntry & { server: string; jump: string | null }
  const entries = new Map<string, Draft>()
  for (const { target, name, config, server, jump } of resolved) {
    if (target !== base && name === null && (!config || isGitOnly(config))) continue
    const id = config ? `${config.user}|${server}` : target
    const entry = entries.get(id)
    if (entry) {
      entry.names.push(target)
      if (name !== null) entry.saved ??= target
      continue
    }
    const port = config && config.port !== 22 ? `:${config.port}` : ''
    const address = config ? `${config.user}@${config.host}${port}` : target.replace(/^.*>/, '')
    const host = config?.host ?? parseTarget(target)?.host ?? target
    const saved = name === null ? null : target
    const via = config?.proxyJump ?? parseTarget(target)?.jump ?? null
    const label = name ?? address
    entries.set(id, {
      ...{ target, label, address, host, via, saved, server, jump },
      parent: null,
      names: [target]
    })
  }
  for (const entry of entries.values()) {
    const friendly = entry.names.find((name) => !isVm(name) && !isAddress(name))
    if (friendly) entry.label = friendly
    // Connect by the default target as written, else by the name the config gives the host.
    entry.target = entry.names.includes(base) ? base : (friendly ?? entry.names[0]!)
  }
  // Each VM follows its jump host.
  const drafts = [...entries.values()]
  const ordered = new Set<Draft>()
  const place = (draft: Draft) => {
    if (ordered.has(draft)) return
    ordered.add(draft)
    for (const vm of drafts.filter((other) => other.jump === draft.server)) {
      vm.parent = draft.target
      vm.via = draft.label
      place(vm)
    }
  }
  for (const draft of drafts) {
    if (!drafts.some((other) => other !== draft && other.server === draft.jump)) place(draft)
  }
  drafts.forEach(place)
  return [...ordered].map(({ server: _server, jump: _jump, ...entry }) => entry)
}

/** `typed` is a target the person entered, listed too (and merged) while it is selected. */
export async function listHosts(
  run: Run,
  base: string,
  typed: string | null,
  files: ConfigFiles = configFiles,
  vms: readonly Vm[] = []
): Promise<HostEntry[]> {
  const known = new Map(vms.map((vm) => [vm.target, vm.name]))
  const targets = [base, ...(await configHosts(files)), ...known.keys(), ...(typed ? [typed] : [])]
  const list = [...new Set(targets)].filter(Boolean)
  const resolve = async (target: string): Promise<Resolved> => {
    const route = parseTarget(target)
    const config = route && (await resolveSsh(run, routeArgs(route)))
    const [server, jump] = await Promise.all([
      config ? serverId(run, config) : target,
      config?.proxyJump ? jumpServer(run, config.proxyJump) : null
    ])
    return { target, name: known.get(target) ?? null, config, server, jump: jump?.id ?? null }
  }
  const resolved: Resolved[] = []
  for (let at = 0; at < list.length; at += 8) {
    resolved.push(...(await Promise.all(list.slice(at, at + 8).map(resolve))))
  }
  return mergeHosts(base, resolved)
}
