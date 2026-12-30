// Which server an ssh command line ends at. An address alone does not say: the same one can exist
// behind two jump hosts, and one jump host can be written as an alias or as user@host.
import type { Run } from './collect.ts'
import { parseSshConfig, type SshConfig } from './parse-local.ts'
import { hopArgs, parseHop } from './target.ts'

export async function resolveSsh(run: Run, args: readonly string[]): Promise<SshConfig | null> {
  const result = await run('ssh', ['-G', ...args], { timeoutMs: 5000 })
  return result.code === 0 ? parseSshConfig(result.stdout) : null
}

const MAX_HOPS = 5

/** Host, port and the way there; the same for every way to write it. */
export async function serverId(run: Run, config: SshConfig, depth = 0): Promise<string> {
  const via = config.proxyJump ? (await jumpServer(run, config.proxyJump, depth + 1)).id : ''
  return `${config.host}|${config.port}|${via && `(${via})`}|${config.proxyCommand ?? ''}`
}

/** The last hop of a ProxyJump value: the machine that opens the connection to the server. */
export async function jumpServer(
  run: Run,
  proxyJump: string,
  depth = 0
): Promise<{ id: string; config: SshConfig | null }> {
  const hops = proxyJump.split(',').map((hop) => hop.trim().replace(/^ssh:\/\//, ''))
  const last = hops.pop() ?? ''
  const hop = parseHop(last)
  const config = hop && depth <= MAX_HOPS ? await resolveSsh(run, hopArgs(hop)) : null
  if (!config) return { id: last, config: null }
  const full = hops.length > 0 ? { ...config, proxyJump: hops.join(',') } : config
  return { id: await serverId(run, full, depth), config: full }
}
