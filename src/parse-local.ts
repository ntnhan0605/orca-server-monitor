// Pure parsers for this Mac's side: lsof, ps and `ssh -G`.
import { splitAddress } from './parse-server.ts'

export type SshSockets = {
  pid: number
  listen: { address: string; port: number }[]
  /** Far ends of established connections, such as { address: '192.0.2.10', port: 22 }. */
  peers: { address: string; port: number }[]
}
export type SshInvocation = { destination: string | null; options: string[]; forwards: string[] }
export type Forward = {
  localPort: number
  remoteHost: string
  remotePort: number
}
export type SshConfig = {
  user: string
  host: string
  port: number
  /** As written: a name, user@host:port, or a comma-separated list. */
  proxyJump: string | null
  proxyCommand: string | null
  forwards: Forward[]
  socks: number[]
}

/** `lsof -F pfnT`: "p" starts a process, "f" a file, "n" is its name and "TST=" its TCP state. */
export function parseLsof(output: string): SshSockets[] {
  const processes: SshSockets[] = []
  let name = ''
  let state = ''
  const endFile = () => {
    const current = processes.at(-1)
    const [local = '', peer] = name.split('->')
    if (current && peer && state === 'ESTABLISHED') {
      const end = splitAddress(peer)
      if (end) current.peers.push(end)
    } else if (current && state === 'LISTEN') {
      const end = splitAddress(local)
      if (end) current.listen.push(end)
    }
    name = ''
    state = ''
  }
  for (const line of output.split('\n')) {
    const value = line.slice(1)
    if (line[0] === 'p') {
      endFile()
      processes.push({ pid: Number(value), listen: [], peers: [] })
    } else if (line[0] === 'f') endFile()
    else if (line[0] === 'n') name = value
    else if (line.startsWith('TST=')) state = value.slice(3)
  }
  endFile()
  return processes
}

export function parsePs(output: string): Map<number, string> {
  const args = new Map<number, string>()
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (match) args.set(Number(match[1]), match[2]!)
  }
  return args
}

const TAKES_VALUE = new Set('BbcDEeFIiJLlmOoPpQRSWw')
/** -o names that decide where ssh connects and what it forwards; everything else is dropped. */
const KEPT_OPTION =
  /^(hostname|port|user|proxyjump|localforward|dynamicforward|clearallforwardings)\s*[= ]/i

/**
 * Reads an ssh command line as ps prints it (words joined by spaces, so a path with spaces can be
 * misread; the callers have fallbacks for that). Keeps only what `ssh -G` needs to resolve it.
 */
export function parseSshArgs(commandLine: string): SshInvocation {
  const words = commandLine.trim().split(/\s+/).slice(1)
  const options: string[] = []
  const forwards: string[] = []
  let destination: string | null = null
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--') {
      destination ??= words[i + 1] ?? null
      break
    }
    if (!word.startsWith('-') || word === '-') {
      // ssh takes options after the destination too; the second plain word starts the command.
      if (destination !== null) break
      destination = word
      continue
    }
    for (let at = 1; at < word.length; at++) {
      const flag = word[at]!
      if (!TAKES_VALUE.has(flag)) continue
      const value = word.slice(at + 1) || words[++i]
      if (value === undefined) break
      if (flag === 'L') forwards.push(value)
      if ('LDFlpJ'.includes(flag) || (flag === 'o' && KEPT_OPTION.test(value))) {
        options.push(`-${flag}`, value)
      }
      break
    }
  }
  return { destination, options, forwards }
}

/** A `localforward` pair from `ssh -G`: "[127.0.0.1]:8085 [127.0.0.1]:8085" or "3 [localhost]:4". */
function forwardOf(listen: string, connect: string): Forward | null {
  const local = splitAddress(listen.includes(':') ? listen : `*:${listen}`)
  const remote = splitAddress(connect)
  if (!local || !remote || connect.startsWith('/')) return null
  return { localPort: local.port, remoteHost: remote.address, remotePort: remote.port }
}

export function parseSshConfig(output: string): SshConfig | null {
  const values = new Map<string, string>()
  const forwards: Forward[] = []
  const socks: number[] = []
  for (const line of output.split('\n')) {
    const space = line.indexOf(' ')
    if (space < 0) continue
    const key = line.slice(0, space)
    const value = line.slice(space + 1).trim()
    if (key === 'localforward') {
      const [listen = '', connect = ''] = value.split(/\s+/)
      const forward = forwardOf(listen, connect)
      if (forward) forwards.push(forward)
    } else if (key === 'dynamicforward') {
      const local = splitAddress(value.includes(':') ? value : `*:${value}`)
      if (local) socks.push(local.port)
    } else values.set(key, value)
  }
  const host = values.get('hostname')?.toLowerCase()
  if (!host) return null
  const port = Number(values.get('port') ?? 22)
  const set = (key: string) => {
    const value = values.get(key)
    return value && value !== 'none' ? value : null
  }
  const user = values.get('user') ?? ''
  return {
    user,
    host,
    port,
    proxyJump: set('proxyjump'),
    proxyCommand: set('proxycommand'),
    forwards,
    socks
  }
}

/** A -L value on its own: "[bind:]port:host:hostport", with IPv6 in brackets. */
export function parseForwardSpec(spec: string): Forward | null {
  const part = String.raw`(\[[^\]]+\]|[^:[\]/]*)`
  const match = new RegExp(`^(?:${part}:)?(\\d+):${part}:(\\d+)$`).exec(spec)
  if (!match) return null
  return {
    localPort: Number(match[2]),
    remoteHost: match[3]!.replace(/^\[|\]$/g, ''),
    remotePort: Number(match[4])
  }
}

/** Every -L value in the raw text, for command lines `parseSshArgs` could not read right. */
export function looseForwards(commandLine: string): Forward[] {
  return [...commandLine.matchAll(/\s-\w*L\s*(\S+)/g)].flatMap((m) => parseForwardSpec(m[1]!) ?? [])
}
