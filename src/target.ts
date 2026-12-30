// What the plugin may hand to ssh. A target is one string everywhere (settings, requests, results):
//   user@host or a ~/.ssh/config name       a server ssh reaches by itself
//   jump>user@host[:port][#own]             a VM reached through one jump host
// ">" and "#" are in no valid name, so the two forms cannot be confused. "#own" keeps the VM's host
// key under a name of its own, for an address that another server in the list also has.

const NAME = '[A-Za-z0-9_][A-Za-z0-9_.-]*'
const PLAIN = /^(?:[A-Za-z0-9_][A-Za-z0-9_.+-]*@)?[A-Za-z0-9_:[][A-Za-z0-9_.:%[\]-]*$/
const HOP = new RegExp(`^(?:(${NAME})@)?(${NAME}|\\[[0-9A-Fa-f:.]+\\])(?::(\\d{1,5}))?$`)
const VM = new RegExp(`^(${NAME})@(${NAME}|\\[[0-9A-Fa-f:.]+\\])(?::(\\d{1,5}))?(#own)?$`)
const MAX = 255

const portOf = (text: string | undefined): number | null => (text === undefined ? null : Number(text))
const isPort = (port: number | null) => port === null || (port >= 1 && port <= 65535)
const bare = (host: string) => host.replace(/^\[|\]$/g, '')

export type Hop = { user: string | null; host: string; port: number | null }
export type Route = {
  /** For ssh's -J; null when ssh reaches the server by itself (or by its own config). */
  jump: string | null
  /** ssh's destination argument. */
  destination: string
  host: string
  port: number | null
  hostKeyAlias: string | null
}

/** user@host without a jump: what the "another server" field and the default setting take. */
export function isPlainTarget(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX && PLAIN.test(value)
}

/** One jump host: a config name or [user@]host[:port]. Never a list, so no commas. */
export function parseHop(value: string): Hop | null {
  const match = value.length <= MAX ? HOP.exec(value) : null
  const port = portOf(match?.[3])
  return match && isPort(port) ? { user: match[1] ?? null, host: bare(match[2]!), port } : null
}

export function parseTarget(value: unknown): Route | null {
  if (isPlainTarget(value)) {
    const host = value.replace(/^.*@/, '')
    return { jump: null, destination: value, host, port: null, hostKeyAlias: null }
  }
  if (typeof value !== 'string') return null
  const [jump = '', rest = '', ...more] = value.split('>')
  const match = rest.length <= MAX ? VM.exec(rest) : null
  const port = portOf(match?.[3])
  if (more.length > 0 || !parseHop(jump) || !match || !isPort(port)) return null
  const host = bare(match[2]!)
  const alias = match[4] ? `${host}-via-${jump}`.replace(/[^A-Za-z0-9_.-]/g, '_') : null
  return { jump, destination: `${match[1]}@${host}`, host, port, hostKeyAlias: alias }
}

export const isValidTarget = (value: unknown): value is string => parseTarget(value) !== null
export const isVm = (target: string) => target.includes('>')

export type VmInput = { jump: string; address: string; port: string; name: string }
export type VmField = 'jump' | 'address' | 'port' | 'name'
export type Vm = { target: string; name: string }

/** Checks each field by itself, so the form can point at the wrong one. */
export function parseVm(input: VmInput, ownKey = false): { vm: Vm } | { error: VmField } {
  const jump = input.jump.trim()
  if (!parseHop(jump)) return { error: 'jump' }
  const at = input.address.trim()
  const split = at.indexOf('@')
  const host = at.slice(split + 1)
  const ipv6 = /^[0-9A-Fa-f:.]+$/.test(bare(host)) && bare(host).split(':').length > 2
  const address = `${at.slice(0, split)}@${ipv6 ? `[${bare(host)}]` : host}`
  if (split < 1 || (!ipv6 && host.includes(':')) || !VM.test(address) || address.length > MAX) {
    return { error: 'address' }
  }
  const port = input.port.trim()
  if (port !== '' && !(/^\d{1,5}$/.test(port) && isPort(Number(port)))) return { error: 'port' }
  const name = input.name.trim()
  if (name.length > 40 || /[\p{Cc}\p{Cf}]/u.test(name)) return { error: 'name' }
  const target = `${jump}>${address}${port ? `:${Number(port)}` : ''}${ownKey ? '#own' : ''}`
  return { vm: { target, name: name || bare(host) } }
}

/** Saved VMs as they are in the settings; anything that does not check out is left out. */
export function savedVms(value: unknown): Vm[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    const { target, name } = (entry ?? {}) as Partial<Record<keyof Vm, unknown>>
    if (typeof target !== 'string' || !isVm(target) || !isValidTarget(target)) return []
    return { target, name: typeof name === 'string' && name ? name.slice(0, 40) : target }
  })
}

/** Everything ssh needs to find the server, for `ssh -G` and for connecting. */
export function routeArgs(route: Route): string[] {
  return [
    ...(route.jump ? ['-J', route.jump] : []),
    ...(route.port === null ? [] : ['-p', String(route.port)]),
    ...(route.hostKeyAlias ? ['-o', `HostKeyAlias=${route.hostKeyAlias}`] : []),
    '--',
    route.destination
  ]
}

export function hopArgs(hop: Hop): string[] {
  const port = hop.port === null ? [] : ['-p', String(hop.port)]
  return [...port, '--', `${hop.user ? `${hop.user}@` : ''}${hop.host}`]
}

/** The command a person runs in a terminal to see and accept a host key. Every part is checked. */
export const terminalCommand = (args: readonly string[]) =>
  ['ssh', ...args.filter((arg) => arg !== '--')].join(' ')
