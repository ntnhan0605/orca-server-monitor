// Runs the commands of one refresh. Every command is an argv array: no local shell is involved.
import { spawn } from 'node:child_process'
import { jumpServer, resolveSsh, serverId } from './identity.ts'
import { joinPorts, type Tunnel } from './join.ts'
import {
  looseForwards,
  parseLsof,
  parsePs,
  parseSshArgs,
  type Forward,
  type SshConfig,
  type SshSockets
} from './parse-local.ts'
import { parseServer } from './parse-server.ts'
import { PROBE } from './probe.ts'
import type { Missing, Process, ServerFailure, Snapshot } from './protocol.ts'
import { sshConfigFile } from './ssh-config.ts'
import { hopArgs, parseHop, parseTarget, routeArgs, terminalCommand, type Route } from './target.ts'

export type RunResult = {
  /** Null when the command did not start or was stopped. */
  code: number | null
  stdout: string
  stderr: string
  problem: 'missing' | 'timeout' | 'failed' | null
}
export type RunOptions = { input?: string; timeoutMs: number; signal?: AbortSignal }
export type Run = (file: string, args: readonly string[], options: RunOptions) => Promise<RunResult>

const MAX_OUTPUT = 4 * 1024 * 1024
const SSH_TIMEOUT_MS = 25_000
/** Two connections and two logins, one after the other. */
const JUMP_TIMEOUT_MS = 45_000
const TOP = 6

export const run: Run = (file, args, { input, timeoutMs, signal }) =>
  new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let problem: RunResult['problem'] = null
    // An app started from the Dock has a short PATH, without lsof's /usr/sbin.
    const path = `${process.env.PATH ?? ''}:/usr/bin:/bin:/usr/sbin:/sbin`
    const child = spawn(file, [...args], {
      // No password or host-key window either, also for the ssh a ProxyJump starts by itself.
      env: { ...process.env, PATH: path, LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' },
      // Its own session: no terminal to prompt on, and stopping it stops a ProxyJump's ssh too.
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stop = (why: 'timeout' | 'failed') => {
      problem ??= why
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // It has already ended.
      }
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    const onAbort = () => stop('failed')
    if (signal?.aborted) onAbort()
    signal?.addEventListener('abort', onAbort)
    const finish = (code: number | null) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr, problem })
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_OUTPUT) stop('failed')
    })
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk
    })
    child.on('error', (error: Error & { code?: string }) => {
      problem ??= error.code === 'ENOENT' ? 'missing' : 'failed'
      finish(null)
    })
    child.on('close', finish)
    // ssh can exit before it reads the script; its exit code tells the story.
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })

/** A fresh connection that opens no forwards, shares no existing one and never prompts. */
export function sshArgs(route: Route, configFile: string, jumped = route.jump !== null): string[] {
  const options = [
    'BatchMode=yes',
    // Through a jump host this also covers the time the jump host takes to reach the VM.
    `ConnectTimeout=${jumped ? 20 : 8}`,
    'ConnectionAttempts=1',
    'ServerAliveInterval=5',
    'ServerAliveCountMax=2',
    'ClearAllForwardings=yes',
    'ControlMaster=no',
    'ControlPath=none',
    'ForwardAgent=no',
    'ForwardX11=no',
    'PermitLocalCommand=no',
    'RemoteCommand=none',
    'UpdateHostKeys=no'
  ]
  const fixed = options.flatMap((option) => ['-o', option])
  return ['-T', '-F', configFile, ...fixed, ...routeArgs(route), 'sh -s']
}

/**
 * Which hop failed. The ssh to the jump host writes to the same stderr; when it ends early the
 * outer ssh adds "Connection closed by UNKNOWN port 65535", since it knows no address itself.
 */
function jumpFailure(text: string): ServerFailure {
  if (/administratively prohibited/i.test(text)) return 'jump_forbidden'
  if (/stdio forwarding failed|channel \d+: open failed/i.test(text)) return 'vm_unreachable'
  const atJump = /closed by UNKNOWN port/i.test(text)
  if (/identification has changed/i.test(text)) {
    return atJump ? 'jump_host_key_changed' : 'vm_host_key_changed'
  }
  if (/host key verification failed/i.test(text)) return atJump ? 'jump_host_key' : 'vm_host_key'
  if (/permission denied|too many authentication failures/i.test(text)) {
    return atJump ? 'jump_auth' : 'vm_auth'
  }
  if (/connection to UNKNOWN port \d+ timed out/i.test(text)) return 'vm_unreachable'
  const reason = /connect to host|could not resolve hostname|timed out|no route|unreachable/i
  return atJump && reason.test(text) ? 'jump_unreachable' : 'vm_unreachable'
}

export function failureOf(result: RunResult, jumped = false): ServerFailure {
  if (result.problem === 'missing') return 'ssh_missing'
  if (result.problem === 'timeout') return 'timeout'
  const text = result.stderr
  if (jumped && result.code === 255) return jumpFailure(text)
  if (/host key verification failed|identification has changed/i.test(text)) return 'host_key'
  if (/permission denied|too many authentication failures/i.test(text)) return 'auth'
  if (/could not resolve hostname/i.test(text)) return 'dns'
  if (/connection refused/i.test(text)) return 'refused'
  if (/timed out|timeout/i.test(text)) return 'timeout'
  return result.code === 255 ? 'unreachable' : 'probe_failed'
}

/**
 * This Mac's tunnels to the server; null when lsof, ps or ssh -G could not tell. `vmHosts` are the
 * addresses of known VMs behind it: a forward to one of those belongs to the VM.
 */
export async function readTunnels(
  run: Run,
  route: Route,
  wanted: SshConfig | null,
  vmHosts: readonly string[] = []
): Promise<{ tunnels: Tunnel[] | null; targetHost: string }> {
  const lsof = await run('lsof', ['-nP', '-a', '-c', '/^ssh$/', '-iTCP', '-F', 'pfnT'], {
    timeoutMs: 8000
  })
  const targetHost = wanted?.host ?? route.host.toLowerCase()
  const unreadable = { tunnels: null, targetHost }
  // lsof exits 1 both for "no match" and for errors; only errors write to stderr.
  const none = lsof.code === 1 && lsof.stdout === '' && lsof.stderr.trim() === ''
  if (!wanted || lsof.problem || (lsof.code !== 0 && lsof.stdout === '' && !none)) return unreadable
  const holders = parseLsof(lsof.stdout).filter((p) => p.listen.length > 0)
  if (holders.length === 0) return { tunnels: [], targetHost }

  const pids = holders.map((p) => p.pid).join(',')
  const ps = await run('ps', ['-ww', '-o', 'pid=,args=', '-p', pids], { timeoutMs: 5000 })
  const commandLines = parsePs(ps.stdout)
  if (ps.problem || commandLines.size === 0) return unreadable

  const [wantedId, jump] = await Promise.all([
    serverId(run, wanted),
    wanted.proxyJump ? jumpServer(run, wanted.proxyJump) : null
  ])
  const ownNames = new Set([targetHost, route.host.toLowerCase()])
  const toVm = new Set(vmHosts.map((host) => host.toLowerCase()))
  const connectsTo = (holder: SshSockets, config: SshConfig | null | undefined) =>
    Boolean(config && !config.proxyJump && !config.proxyCommand) &&
    holder.peers.some((p) => p.address === config!.host && p.port === config!.port)

  const tunnels: Tunnel[] = []
  for (const holder of holders) {
    const commandLine = commandLines.get(holder.pid)
    if (commandLine === undefined) continue // It ended between lsof and ps.
    const { destination, options } = parseSshArgs(commandLine)
    // `ssh -G` turns an alias from ~/.ssh/config into the host it stands for, without connecting.
    const config =
      destination && !destination.startsWith('-')
        ? await resolveSsh(run, [...options, '--', destination])
        : null
    const id = config && (await serverId(run, config))
    const own = id === wantedId || connectsTo(holder, wanted)
    // `ssh -L 8080:<vm>:80 jump`: the jump host's connection, but a forward to the VM.
    const throughJump = !own && jump !== null && (id === jump.id || connectsTo(holder, jump.config))
    if (!own && !throughJump) continue

    const belongs = (forward: Forward) => {
      const host = forward.remoteHost.toLowerCase()
      return throughJump ? ownNames.has(host) : !toVm.has(host)
    }
    const declared = id === wantedId || throughJump ? (config?.forwards ?? []) : []
    const known = [...declared, ...looseForwards(commandLine)]
    const ports = new Set(holder.listen.map((l) => l.port))
    for (const localPort of ports) {
      if (config?.socks.includes(localPort)) continue
      const forward = known.find((f) => f.localPort === localPort) ?? null
      if (forward ? !belongs(forward) : throughJump) continue
      tunnels.push({ localPort, listening: true, forward })
    }
    for (const forward of declared) {
      if (!ports.has(forward.localPort) && belongs(forward)) {
        tunnels.push({ localPort: forward.localPort, listening: false, forward })
      }
    }
  }
  // Two tunnels can declare one port; the one that holds it wins.
  const held = new Set(tunnels.filter((t) => t.listening).map((t) => t.localPort))
  const seen = new Set<number>()
  return {
    targetHost,
    tunnels: tunnels.filter((t) => {
      if ((!t.listening && held.has(t.localPort)) || seen.has(t.localPort)) return false
      seen.add(t.localPort)
      return true
    })
  }
}

function top(processes: readonly Process[], value: (p: Process) => number): Process[] {
  return [...processes].sort((a, b) => value(b) - value(a)).slice(0, TOP)
}

const HOST_KEY = /host_key/

/** What to run in a terminal to look at the key of the hop that failed. */
function hostKeyCommand(
  failure: ServerFailure,
  route: Route,
  config: SshConfig | null
): string | null {
  if (!HOST_KEY.test(failure)) return null
  if (!failure.startsWith('jump')) return terminalCommand(routeArgs(route))
  const hop = parseHop((route.jump ?? config?.proxyJump ?? '').split(',')[0]!)
  return hop && terminalCommand(hopArgs(hop))
}

export async function collect(
  target: string,
  options: { run?: Run; signal?: AbortSignal; vmHosts?: readonly string[]; configFile?: string } = {}
): Promise<Snapshot> {
  const started = Date.now()
  const execute: Run = (file, args, opts) =>
    (options.run ?? run)(file, args, { ...opts, signal: options.signal })
  const base = { target, server: null, ports: [], missing: [] as Missing[], command: null }
  const route = parseTarget(target)
  if (!route) return { ...base, at: started, durationMs: 0, failure: 'invalid_target' }
  const [config, configFile] = await Promise.all([
    resolveSsh(execute, routeArgs(route)),
    options.configFile ?? sshConfigFile()
  ])
  const jumped = route.jump !== null || config?.proxyJump != null
  const [local, ssh] = await Promise.all([
    readTunnels(execute, route, config, options.vmHosts),
    execute('ssh', sshArgs(route, configFile, jumped), {
      input: PROBE,
      timeoutMs: jumped ? JUMP_TIMEOUT_MS : SSH_TIMEOUT_MS
    })
  ])
  const parsed = parseServer(ssh.stdout)
  const missing: Missing[] = local.tunnels ? [] : ['tunnels']
  if (parsed) {
    const { host } = parsed
    if (!parsed.listeners) missing.push('ports')
    if (!parsed.containers && !parsed.absent.includes('docker')) missing.push('docker')
    if (!parsed.processes || parsed.processes.every((p) => p.cpu === null)) missing.push('processes')
    if (Object.values(host).some((value) => value === null)) missing.push('host')
  }
  const failure = parsed ? null : failureOf(ssh, jumped)
  return {
    target,
    at: Date.now(),
    durationMs: Date.now() - started,
    ports: joinPorts({
      listeners: parsed?.listeners ?? null,
      published: parsed?.published ?? [],
      tunnels: local.tunnels,
      targetHost: local.targetHost
    }),
    server: parsed && {
      containers: parsed.containers,
      topCpu: parsed.processes?.some((p) => p.cpu !== null)
        ? top(parsed.processes, (p) => p.cpu ?? 0)
        : null,
      topMem: parsed.processes && top(parsed.processes, (p) => p.rssBytes),
      host: parsed.host,
      os: parsed.os,
      absent: parsed.absent
    },
    failure,
    command: failure && hostKeyCommand(failure, route, config),
    missing
  }
}
