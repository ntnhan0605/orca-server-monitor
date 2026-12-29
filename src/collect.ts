// Runs the commands of one refresh. Every command is an argv array: no local shell is involved.
import { spawn } from 'node:child_process'
import { joinPorts, type Tunnel } from './join.ts'
import {
  looseForwards,
  parseLsof,
  parsePs,
  parseSshArgs,
  parseSshConfig,
  type SshConfig
} from './parse-local.ts'
import { parseServer } from './parse-server.ts'
import { PROBE } from './probe.ts'
import type { Missing, Process, ServerFailure, Snapshot } from './protocol.ts'
import { isValidTarget } from './target.ts'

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
export function sshArgs(target: string): string[] {
  const options = [
    'BatchMode=yes',
    'ConnectTimeout=8',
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
  return ['-T', ...options.flatMap((option) => ['-o', option]), '--', target, 'sh -s']
}

export function failureOf(result: RunResult): ServerFailure {
  if (result.problem === 'missing') return 'ssh_missing'
  if (result.problem === 'timeout') return 'timeout'
  const text = result.stderr
  if (/host key verification failed|identification has changed/i.test(text)) return 'host_key'
  if (/permission denied|too many authentication failures/i.test(text)) return 'auth'
  if (/could not resolve hostname/i.test(text)) return 'dns'
  if (/connection refused/i.test(text)) return 'refused'
  if (/timed out|timeout/i.test(text)) return 'timeout'
  return result.code === 255 ? 'unreachable' : 'probe_failed'
}

export async function resolveSsh(run: Run, args: readonly string[]): Promise<SshConfig | null> {
  const result = await run('ssh', ['-G', ...args], { timeoutMs: 5000 })
  return result.code === 0 ? parseSshConfig(result.stdout) : null
}

/** This Mac's tunnels to `target`; null when lsof, ps or ssh -G could not tell. */
export async function readTunnels(
  run: Run,
  target: string
): Promise<{ tunnels: Tunnel[] | null; targetHost: string }> {
  const [wanted, lsof] = await Promise.all([
    resolveSsh(run, ['--', target]),
    run('lsof', ['-nP', '-a', '-c', '/^ssh$/', '-iTCP', '-F', 'pfnT'], { timeoutMs: 8000 })
  ])
  const targetHost = wanted?.host ?? target.replace(/^.*@/, '').toLowerCase()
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
    const samePeer = holder.peers.some((p) => p.address === wanted.host && p.port === wanted.port)
    if (config?.identity !== wanted.identity && !samePeer) continue

    const declared = config?.identity === wanted.identity ? config.forwards : []
    const known = [...declared, ...looseForwards(commandLine)]
    const ports = new Set(holder.listen.map((l) => l.port))
    for (const localPort of ports) {
      if (config?.socks.includes(localPort)) continue
      const forward = known.find((f) => f.localPort === localPort) ?? null
      tunnels.push({ localPort, listening: true, forward })
    }
    for (const forward of declared) {
      if (!ports.has(forward.localPort)) {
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

export async function collect(
  target: string,
  options: { run?: Run; signal?: AbortSignal } = {}
): Promise<Snapshot> {
  const started = Date.now()
  const execute: Run = (file, args, opts) =>
    (options.run ?? run)(file, args, { ...opts, signal: options.signal })
  const base = { target, server: null, ports: [], missing: [] as Missing[] }
  if (!isValidTarget(target)) {
    return { ...base, at: started, durationMs: 0, failure: 'invalid_target' }
  }
  const [local, ssh] = await Promise.all([
    readTunnels(execute, target),
    execute('ssh', sshArgs(target), { input: PROBE, timeoutMs: SSH_TIMEOUT_MS })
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
    failure: parsed ? null : failureOf(ssh),
    missing
  }
}
