// Joins what listens on the server with this Mac's tunnels to it.
import type { Forward } from './parse-local.ts'
import type { Listener, Published } from './parse-server.ts'
import type { PortRow } from './protocol.ts'

/** One local port an ssh tunnel to the target holds, or declares. */
export type Tunnel = { localPort: number; listening: boolean; forward: Forward | null }

const WILDCARD = new Set(['*', '0.0.0.0', '::'])
const isLoopback = (address: string) => address === '::1' || address.startsWith('127.')

/** Ports and names a browser cannot open. */
const NOT_HTTP_PORTS = new Set([
  22, 25, 53, 1433, 1521, 2181, 3306, 5432, 5672, 6379, 9042, 9092, 11211, 27017
])
const NOT_HTTP_NAMES = /postgres|mysql|mariadb|redis|mongo|memcached|kafka|sshd/i

/** Whether a connection made on the server to `host` reaches a socket bound to `address`. */
function reaches(host: string, address: string, targetHost: string): boolean {
  const name = host.toLowerCase()
  if (WILDCARD.has(address)) return isOwn(name, targetHost) || name === address
  if (name === 'localhost') return address === '127.0.0.1' || address === '::1'
  return name === address
}

function isOwn(host: string, targetHost: string): boolean {
  return host === 'localhost' || host === targetHost || isLoopback(host) || WILDCARD.has(host)
}

function ownersOf(listener: Listener, published: readonly Published[]): string[] {
  if (listener.processes.length > 0) return listener.processes.map((p) => p.name)
  return published
    .filter(
      (p) =>
        p.port === listener.port &&
        (p.address === listener.address ||
          (WILDCARD.has(p.address) && WILDCARD.has(listener.address)))
    )
    .map((p) => p.container)
}

const unique = (values: string[]) => [...new Set(values)]

export function joinPorts(input: {
  listeners: readonly Listener[] | null
  published: readonly Published[]
  /** Null when this Mac's tunnels could not be read. */
  tunnels: readonly Tunnel[] | null
  targetHost: string
}): PortRow[] {
  const { listeners, published, tunnels, targetHost } = input
  const rows: PortRow[] = []
  const covered = new Set<Listener>()
  const describe = (found: readonly Listener[]) => ({
    owners: unique(found.flatMap((l) => ownersOf(l, published))),
    exposed: found.some((l) => !isLoopback(l.address))
  })

  for (const { localPort, listening, forward } of tunnels ?? []) {
    const base = {
      key: `L${localPort}:${forward ? `${forward.remoteHost}:${forward.remotePort}` : ''}`,
      localPort,
      remotePort: forward?.remotePort ?? null,
      remoteHost: null,
      owners: [],
      exposed: false,
      url: null
    }
    if (!forward) {
      rows.push({ ...base, state: 'unmapped' })
      continue
    }
    const host = forward.remoteHost.toLowerCase()
    const found = (listeners ?? []).filter(
      (l) => l.port === forward.remotePort && reaches(host, l.address, targetHost)
    )
    if (!listening) {
      rows.push({ ...base, ...describe(found), state: 'inactive' })
    } else if (found.length > 0) {
      for (const listener of found) covered.add(listener)
      const about = describe(found)
      const containerPorts = published
        .filter((p) => p.port === forward.remotePort && about.owners.includes(p.container))
        .map((p) => p.containerPort)
      const http =
        ![forward.remotePort, ...containerPorts].some((port) => NOT_HTTP_PORTS.has(port)) &&
        !about.owners.some((name) => NOT_HTTP_NAMES.test(name))
      const url = http ? `http://localhost:${localPort}` : null
      rows.push({ ...base, ...about, state: 'forwarded', url })
    } else if (!isOwn(host, targetHost)) {
      rows.push({ ...base, remoteHost: forward.remoteHost, state: 'external' })
    } else {
      rows.push({ ...base, state: listeners ? 'dead' : 'unverified' })
    }
  }

  const rest = new Map<number, Listener[]>()
  for (const listener of listeners ?? []) {
    if (covered.has(listener)) continue
    rest.set(listener.port, [...(rest.get(listener.port) ?? []), listener])
  }
  const coveredPorts = new Set([...covered].map((l) => l.port))
  for (const [port, found] of rest) {
    // The other address family of a port that is already forwarded is the same service.
    if (coveredPorts.has(port)) {
      const names = describe(found).owners
      const known = [...covered].filter((l) => l.port === port).flatMap((l) => ownersOf(l, published))
      if (names.every((name) => known.includes(name))) continue
    }
    rows.push({
      key: `R${port}`,
      state: tunnels ? 'unforwarded' : 'unknown',
      localPort: null,
      remotePort: port,
      remoteHost: null,
      ...describe(found),
      url: null
    })
  }
  const order = (row: PortRow) => row.localPort ?? row.remotePort ?? 0
  return rows.sort((a, b) => order(a) - order(b))
}
