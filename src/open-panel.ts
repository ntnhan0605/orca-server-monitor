// The command behind the status bar item. Orca's plugin API cannot open a panel, but its CLI can:
// `orca plugin open <plugin key> --panel <id>`, which leaves an open panel open and never brings
// Orca's window forward.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Run, RunResult } from './collect.ts'

export const SHOW_COMMAND = 'show'
export const PANEL_ID = 'server-monitor'
const TIMEOUT_MS = 10_000

export type OpenResult = 'opened' | 'no_cli' | 'timeout' | 'failed'
type Env = Record<string, string | undefined>

/**
 * Where the CLI can be: the one Orca names for its workers, then the PATH, then the usual install
 * places. On Linux it is `orca-ide`; plain `orca` there is the GNOME screen reader.
 */
export function cliCandidates(env: Env, platform: string, home: string): string[] {
  const named = env.ORCA_CLI_COMMAND?.trim()
  const usual =
    platform === 'darwin'
      ? [
          'orca',
          '/Applications/Orca.app/Contents/Resources/bin/orca',
          join(home, 'Applications/Orca.app/Contents/Resources/bin/orca'),
          '/usr/local/bin/orca',
          join(home, '.local/bin/orca')
        ]
      : ['orca-ide', '/opt/Orca/resources/bin/orca-ide', join(home, '.local/bin/orca-ide')]
  return [...new Set([...(named ? [named] : []), ...usual])]
}

/** An installed copy runs from `plugins/<plugin key>/<content hash>/`; null for any other folder. */
export function installedKey(root: string, id: string): string | null {
  const key = basename(dirname(root))
  const installed =
    basename(dirname(dirname(root))) === 'plugins' && /^[0-9a-f]{16,}$/i.test(basename(root))
  return installed && key.endsWith(`.${id}`) ? key : null
}

function resultOf(answer: RunResult): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(answer.stdout) as { ok?: unknown; result?: unknown }
    if (answer.code !== 0 || parsed.ok !== true) return null
    return (parsed.result ?? {}) as Record<string, unknown>
  } catch {
    return null
  }
}

/** The key of the development copy: Orca does not tell a worker its key, but its CLI lists it. */
function developmentKey(list: Record<string, unknown>, id: string): string | null {
  const plugins = Array.isArray(list.plugins) ? (list.plugins as Record<string, unknown>[]) : []
  const own = plugins.find(
    (p) => p.isDev === true && typeof p.pluginKey === 'string' && p.pluginKey.endsWith(`.${id}`)
  )
  return own ? String(own.pluginKey) : null
}

export type OpenOptions = {
  run: Run
  /** The plugin's folder and its manifest `id`. */
  root: string
  id: string
  env?: Env
  platform?: string
  home?: string
}

export async function openPanel(options: OpenOptions): Promise<OpenResult> {
  const { run, root, id } = options
  const candidates = cliCandidates(
    options.env ?? process.env,
    options.platform ?? process.platform,
    options.home ?? homedir()
  )
  let cli: string | null = null
  const orca = async (args: string[]): Promise<RunResult> => {
    let answer: RunResult = { code: null, stdout: '', stderr: '', problem: 'missing' }
    for (const file of cli ? [cli] : candidates) {
      answer = await run(file, args, { timeoutMs: TIMEOUT_MS })
      if (answer.problem !== 'missing') {
        cli = file
        break
      }
    }
    return answer
  }
  const failure = (answer: RunResult): OpenResult =>
    answer.problem === 'missing' ? 'no_cli' : answer.problem === 'timeout' ? 'timeout' : 'failed'

  let key = installedKey(root, id)
  if (!key) {
    const answer = await orca(['plugin', 'list', '--json'])
    const list = resultOf(answer)
    if (!list) return failure(answer)
    key = developmentKey(list, id)
    if (!key) return 'failed'
  }
  const answer = await orca(['plugin', 'open', key, '--panel', PANEL_ID, '--json'])
  return resultOf(answer) ? 'opened' : failure(answer)
}

/** Clicks while one is running join it. */
export function once<T>(work: () => Promise<T>): () => Promise<T> {
  let current: Promise<T> | null = null
  return () => (current ??= work().finally(() => (current = null)))
}
