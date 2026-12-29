// The plugin's worker: runs one refresh at a time and answers the panel. It keeps nothing on disk;
// the panel saves the chosen server in the plugin's settings.
import type { OrcaWorkerApi } from 'orca/worker'
import { collect, run } from './collect.ts'
import { listHosts } from './hosts.ts'
import type { Snapshot } from './protocol.ts'
import { isValidTarget } from './target.ts'

type Read = (target: string, signal: AbortSignal) => Promise<Snapshot>
type Current = {
  target: string
  controller: AbortController
  waiting: number
  result: Promise<Snapshot>
}

/**
 * One run at a time. Calls for the same target share it; another target waits for it to end, or
 * stops it with `takeOver`, so switching servers does not wait for a slow one. A run nobody waits
 * for any more is stopped too.
 */
export function createRefresher(
  read: Read
): (target: string, signal?: AbortSignal, takeOver?: boolean) => Promise<Snapshot> {
  let current: Current | null = null
  return async function refresh(target, signal, takeOver = false) {
    while (current && (current.target !== target || current.controller.signal.aborted)) {
      if (takeOver && current.target !== target) current.controller.abort()
      await current.result.catch(() => {})
    }
    signal?.throwIfAborted()
    if (!current) {
      const controller = new AbortController()
      const result = read(target, controller.signal).finally(() => (current = null))
      current = { target, controller, waiting: 0, result }
    }
    const mine = current
    mine.waiting++
    const leave = () => {
      if (--mine.waiting === 0) mine.controller.abort()
    }
    signal?.addEventListener('abort', leave)
    try {
      const snapshot = await mine.result
      signal?.throwIfAborted()
      mine.controller.signal.throwIfAborted()
      return snapshot
    } finally {
      signal?.removeEventListener('abort', leave)
    }
  }
}

/** The default target from Settings and the server chosen in the panel; '' when there is none. */
export async function readChoice(
  orca: Pick<OrcaWorkerApi, 'settings'>
): Promise<{ base: string; selected: string }> {
  const [configured, saved] = await Promise.all([
    orca.settings.get('target'),
    orca.settings.get('selected')
  ])
  const base = typeof configured === 'string' ? configured.trim() : ''
  const choice = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null
  const valid = choice?.base === base && isValidTarget(choice.target)
  return { base, selected: valid ? String(choice.target) : base }
}

let stopping = new AbortController()

export default function activate(orca: OrcaWorkerApi): void {
  stopping = new AbortController()
  const stopped = stopping.signal
  const refresh = createRefresher((target, signal) =>
    collect(target, { signal: AbortSignal.any([signal, stopped]) })
  )
  orca.panels.handle('monitor.refresh', async (input, { signal }) => {
    const target = input?.target ?? (await readChoice(orca)).selected
    const snapshot = await refresh(target, signal, input?.switched === true)
    // The reason code only: ssh's own message could carry a server banner.
    if (snapshot.failure) orca.log(`refresh failed: ${snapshot.failure}`)
    return snapshot
  })
  orca.panels.handle('monitor.hosts', async () => {
    const { base, selected } = await readChoice(orca)
    const runHere: typeof run = (file, args, options) =>
      run(file, args, { ...options, signal: stopped })
    return { base, selected, hosts: await listHosts(runHere, base, selected) }
  })
}

export function deactivate(): void {
  // Ends this plugin's own ssh, lsof and ps, nothing else.
  stopping.abort()
}
