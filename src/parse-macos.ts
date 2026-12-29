// Pure parsers for the macOS half of src/probe.ts.
import { splitAddress, type Listener, type ProcessRow, type Section } from './parse-server.ts'
import type { HostStats } from './protocol.ts'

/** "tcp4 0 0 127.0.0.1.8080 *.* LISTEN": every listener, but without its process. */
function parseNetstat(lines: readonly string[]): Listener[] {
  const listeners: Listener[] = []
  for (const line of lines) {
    const fields = line.trim().split(/\s+/)
    if (!fields[0]?.startsWith('tcp') || fields[5] !== 'LISTEN') continue
    const local = splitAddress(fields[3]!.replace(/\.(\d+)$/, ':$1'))
    if (local) listeners.push({ ...local, processes: [] })
  }
  return listeners
}

/** `lsof -F pcn` names the processes of the user who logs in only. */
function parseNames(lines: readonly string[]): Listener[] {
  const found: Listener[] = []
  let pid = 0
  let name = ''
  for (const line of lines) {
    const value = line.slice(1)
    if (line[0] === 'p') pid = Number(value)
    else if (line[0] === 'c') name = value.replace(/\\x20/g, ' ')
    else if (line[0] === 'n') {
      const local = splitAddress(value)
      if (local) found.push({ ...local, processes: [{ name, pid }] })
    }
  }
  return found
}

export function macListeners(found: Map<string, Section>): Listener[] | null {
  const netstat = found.get('netstat')
  if (netstat?.code !== 0) return null
  const named = parseNames(found.get('lsof')?.lines ?? [])
  return parseNetstat(netstat.lines).map((listener) => ({
    ...listener,
    processes: named
      .filter((n) => n.port === listener.port && n.address === listener.address)
      .flatMap((n) => n.processes)
  }))
}

/** "[[dd-]hh:]mm:ss" in seconds. */
export function elapsed(text: string): number {
  const [clock = '', days = '0'] = text.split('-').reverse()
  return clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86400
}

export function macProcessRows(lines: readonly string[]): ProcessRow[] {
  return lines.flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+([\d:-]+)\s+(.+?)\s*$/.exec(line)
    if (!m) return []
    return {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssKb: Number(m[3]),
      cpu: Number(m[4]),
      uptimeSec: elapsed(m[5]!),
      comm: m[6]!
    }
  })
}

const first = (section: Section | undefined) => section?.lines[0] ?? ''
const positive = (text: string | undefined) => (Number(text) > 0 ? Number(text) : null)

export function macHost(found: Map<string, Section>): HostStats {
  const vm = found.get('vmstat')?.lines ?? []
  const pageSize = Number(/page size of (\d+)/.exec(vm[0] ?? '')?.[1])
  const pages = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`).exec(vm.find((l) => l.startsWith(name)) ?? '')?.[1])
  // What Activity Monitor calls "Memory Used": app memory, wired and compressed.
  const used =
    (pages('Anonymous pages') -
      pages('Pages purgeable') +
      pages('Pages wired down') +
      pages('Pages occupied by compressor')) *
    pageSize
  const memTotal = positive(first(found.get('memsize')))
  const swap = first(found.get('swap'))
  const megabytes = (name: string) => {
    const match = new RegExp(`${name} = ([\\d.]+)M`).exec(swap)
    return match ? Number(match[1]) * 1024 ** 2 : null
  }
  const load = /^\{ ([\d.]+) ([\d.]+) ([\d.]+) \}/.exec(first(found.get('load')))
  const boot = Number(/sec = (\d+)/.exec(first(found.get('boot')))?.[1])
  const now = Number(first(found.get('now')) || NaN)
  const disk = /\s(\d+)\s+(\d+)\s+\d+\s+(\d+)%\s+\//.exec(found.get('df')?.lines[1] ?? '')
  return {
    load: load ? [Number(load[1]), Number(load[2]), Number(load[3])] : null,
    cores: positive(first(found.get('cores'))),
    uptimeSec: Number.isFinite(now - boot) ? now - boot : null,
    memTotal,
    memAvailable: memTotal && Number.isFinite(used) ? Math.max(0, memTotal - used) : null,
    swapTotal: megabytes('total'),
    swapFree: megabytes('free'),
    disks: disk
      ? [
          {
            mount: '/',
            totalBytes: Number(disk[1]) * 1024,
            usedBytes: Number(disk[2]) * 1024,
            percent: Number(disk[3])
          }
        ]
      : null
  }
}
