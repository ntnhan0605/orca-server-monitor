// Pure parsers for what src/probe.ts prints.
import { macHost, macListeners, macProcessRows } from './parse-macos.ts'
import type { Container, Disk, Health, HostStats, Process } from './protocol.ts'

export type Listener = {
  address: string
  port: number
  processes: { name: string; pid: number }[]
}
export type Published = { container: string; address: string; port: number; containerPort: number }
export type ParsedServer = {
  listeners: Listener[] | null
  containers: Container[] | null
  published: Published[]
  processes: Process[] | null
  host: HostStats
  os: 'linux' | 'macos'
  absent: ('docker' | 'ss')[]
}

export type Section = { lines: string[]; code: number }

/** Sections that reached their end marker: a cut-off one counts as missing. */
export function sections(output: string): Map<string, Section> {
  const found = new Map<string, Section>()
  let name: string | null = null
  let lines: string[] = []
  for (const line of output.split('\n')) {
    const begin = /^@@begin (\w+)$/.exec(line)
    const end = /^@@end (\w+) (\d+)$/.exec(line)
    if (begin) {
      name = begin[1]!
      lines = []
    } else if (end && end[1] === name) {
      found.set(end[1]!, { lines, code: Number(end[2]) })
      name = null
    } else if (name !== null && line.trim() !== '') {
      lines.push(line)
    }
  }
  return found
}

export function splitAddress(value: string): { address: string; port: number } | null {
  const colon = value.lastIndexOf(':')
  const port = Number(value.slice(colon + 1))
  if (colon < 0 || !Number.isInteger(port) || port < 1 || port > 65535) return null
  const address = value.slice(0, colon).replace(/%[^\]]*/, '').replace(/^\[|\]$/g, '')
  return { address: address === '' ? '*' : address, port }
}

export function parseSs(lines: readonly string[]): Listener[] {
  const listeners: Listener[] = []
  for (const line of lines) {
    const fields = line.trim().split(/\s+/)
    const local = fields[0] === 'LISTEN' && fields[3] ? splitAddress(fields[3]) : null
    if (!local) continue
    const processes = [...line.matchAll(/\("([^"]*)",pid=(\d+)/g)].map((m) => ({
      name: m[1]!,
      pid: Number(m[2])
    }))
    listeners.push({ ...local, processes })
  }
  return listeners
}

/** "127.0.0.1:8000-8001->80-81/tcp, 9001/tcp": published TCP ports only. */
export function parsePublished(container: string, ports: string): Published[] {
  const published: Published[] = []
  for (const part of ports.split(',')) {
    const match = /^(.*):(\d+)(?:-(\d+))?->(\d+)(?:-\d+)?\/tcp$/.exec(part.trim())
    if (!match) continue
    const first = Number(match[2])
    const last = Number(match[3] ?? match[2])
    const address = match[1]!.replace(/^\[|\]$/g, '')
    for (let port = first; port <= last && port <= 65535; port++) {
      published.push({ container, address, port, containerPort: Number(match[4]) + port - first })
    }
  }
  return published
}

function healthOf(status: string): Health {
  if (/\(unhealthy\)/.test(status)) return 'unhealthy'
  if (/\(health: starting\)/.test(status)) return 'starting'
  return /\(healthy\)/.test(status) ? 'healthy' : null
}

export function parseDocker(lines: readonly string[]): {
  containers: Container[]
  published: Published[]
} {
  const containers: Container[] = []
  const published: Published[] = []
  for (const line of lines) {
    const [name, state, status, ports = ''] = line.split('\t')
    if (!name || !state || status === undefined) continue
    const own = parsePublished(name, ports)
    published.push(...own)
    const labels = own.map((p) =>
      p.port === p.containerPort ? `${p.port}` : `${p.port}→${p.containerPort}`
    )
    containers.push({ name, state, health: healthOf(status), status, ports: [...new Set(labels)] })
  }
  return { containers, published }
}

export function parseDf(lines: readonly string[]): Disk[] {
  const disks: Disk[] = []
  for (const line of lines) {
    const match = /\s(\d+)\s+(\d+)\s+(-?\d+)\s+(\d+)%\s+(\/.*)$/.exec(line)
    if (!match || match[5]!.startsWith('/boot') || Number(match[1]) === 0) continue
    disks.push({
      mount: match[5]!,
      totalBytes: Number(match[1]),
      usedBytes: Number(match[2]),
      percent: Number(match[4])
    })
  }
  return disks
}

type Ticks = { at: number; byPid: Map<number, { ticks: number; start: string }> }

function parseTicks(section: Section | undefined): Ticks | null {
  const at = Number(section?.lines[0])
  if (!section || section.code !== 0 || !Number.isFinite(at)) return null
  const byPid: Ticks['byPid'] = new Map()
  for (const line of section.lines.slice(1)) {
    const [pid, user, system, start] = line.trim().split(/\s+/)
    const ticks = Number(user) + Number(system)
    if (start && Number.isFinite(ticks)) byPid.set(Number(pid), { ticks, start })
  }
  return { at, byPid }
}

export type ProcessRow = {
  pid: number
  ppid: number
  rssKb: number
  uptimeSec: number
  comm: string
  /** Set when ps itself gives the CPU share (macOS). */
  cpu?: number
}

/** The probe's shell, what it started, and the short-lived ssh session above it. */
export function probePids(rows: readonly ProcessRow[], self: number): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const own = new Set([self])
  // Children can be listed before their parents once pids wrap, so repeat until nothing is added.
  for (let size = 0; size !== own.size; ) {
    size = own.size
    for (const row of rows) if (own.has(row.ppid)) own.add(row.pid)
  }
  let parent = byPid.get(byPid.get(self)?.ppid ?? -1)
  while (parent && parent.pid > 1 && parent.uptimeSec <= 60) {
    if (!/^sshd|^(ba|da|z|fi)?sh$/.test(parent.comm)) break
    own.add(parent.pid)
    parent = byPid.get(parent.ppid)
  }
  return own
}

function linuxProcessRows(lines: readonly string[]): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of lines) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      uptimeSec: Number(match[4]),
      comm: match[5]!
    })
  }
  return rows
}

function parseProcesses(found: Map<string, Section>, macos: boolean): Process[] | null {
  const ps = found.get('ps')
  if (!ps || ps.code !== 0) return null
  const rows = macos ? macProcessRows(ps.lines) : linuxProcessRows(ps.lines)
  if (rows.length === 0) return null
  const own = probePids(rows, Number(found.get('self')?.lines[0] ?? -1))
  const names = interpreterNames(found)
  const before = parseTicks(found.get('cpu1'))
  const after = parseTicks(found.get('cpu2'))
  const hz = Number(found.get('tick')?.lines[0]) || 100
  const seconds = before && after ? after.at - before.at : 0
  return rows
    .filter((row) => !own.has(row.pid))
    .map((row) => {
      const a = before?.byPid.get(row.pid)
      const b = after?.byPid.get(row.pid)
      const same = a && b && a.start === b.start && seconds > 0
      return {
        pid: row.pid,
        name: names.get(row.pid) ?? row.comm,
        cpu: row.cpu ?? (same ? Math.max(0, ((b.ticks - a.ticks) / hz / seconds) * 100) : null),
        rssBytes: row.rssKb * 1024,
        uptimeSec: row.uptimeSec
      }
    })
}

/** Node names its main thread "MainThread"; the exe file name says what it really is. */
function interpreterNames(found: Map<string, Section>): Map<number, string> {
  const names = new Map<number, string>()
  for (const line of found.get('exe')?.lines ?? []) {
    const match = /^(\d+) (.+?)(?: \(deleted\))?$/.exec(line)
    if (match) names.set(Number(match[1]), match[2]!)
  }
  return names
}

function numberAt(section: Section | undefined, index: number): number | null {
  const text = section?.lines[0]?.trim().split(/\s+/)[index]
  const value = text === undefined ? NaN : Number(text)
  return Number.isFinite(value) ? value : null
}

function parseHost(found: Map<string, Section>): HostStats {
  const memory = new Map<string, number>()
  for (const line of found.get('mem')?.lines ?? []) {
    const match = /^(\w+):\s+(\d+) kB$/.exec(line.trim())
    if (match) memory.set(match[1]!, Number(match[2]) * 1024)
  }
  const load = [0, 1, 2].map((index) => numberAt(found.get('load'), index))
  const disks = parseDf(found.get('df')?.lines ?? [])
  return {
    load: load.every((value) => value !== null) ? (load as [number, number, number]) : null,
    cores: numberAt(found.get('cores'), 0),
    uptimeSec: numberAt(found.get('uptime'), 0),
    memTotal: memory.get('MemTotal') ?? null,
    memAvailable: memory.get('MemAvailable') ?? null,
    swapTotal: memory.get('SwapTotal') ?? null,
    swapFree: memory.get('SwapFree') ?? null,
    disks: disks.length > 0 ? disks : null
  }
}

/** Null when nothing of the probe arrived. */
export function parseServer(output: string): ParsedServer | null {
  const found = sections(output)
  if (found.size === 0) return null
  const macos = found.get('os')?.lines[0] === 'Darwin'
  const ss = found.get('ss')
  const docker = found.get('docker')
  const parsedDocker = docker?.code === 0 ? parseDocker(docker.lines) : null
  const names = interpreterNames(found)
  // A failed or cut-off `ss` must not read as "nothing listens".
  const listeners = macos ? macListeners(found) : ss?.code === 0 ? parseSs(ss.lines) : null
  for (const listener of listeners ?? []) {
    for (const process of listener.processes) process.name = names.get(process.pid) ?? process.name
  }
  return {
    listeners,
    containers: parsedDocker?.containers ?? null,
    published: parsedDocker?.published ?? [],
    processes: parseProcesses(found, macos),
    host: macos ? macHost(found) : parseHost(found),
    os: macos ? 'macos' : 'linux',
    // 127 is the shell's (and timeout's) "command not found".
    absent: (['docker', 'ss'] as const).filter((name) => found.get(name)?.code === 127)
  }
}
