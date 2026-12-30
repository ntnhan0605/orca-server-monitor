// Keeps the status bar item current for the selected server, with the panel open or closed.
import type { Snapshot } from './protocol.ts'
import { loadingItem, noServerItem, statusItem, type StatusItem } from './summary.ts'
import { parseTarget } from './target.ts'
import type { Messages } from './text.ts'

const REFRESH_MS = 60_000
/** 1, 2, 4, then 8 minutes between tries while the server cannot be read. */
const MAX_DOUBLINGS = 3
/** Older numbers are taken down: a run is overdue, for example after this Mac slept. */
const STALE_MS = 95_000

export type MonitorOptions = {
  /** The collector shared with the panel; `takeOver` stops a run for another server. */
  refresh(target: string, takeOver: boolean): Promise<Snapshot>
  /** The name people know the server by. */
  label(target: string): Promise<string>
  update(item: StatusItem): void
  /** The text of the language shown now; call `redraw` when it changes. */
  text(): Messages
  log(message: string): void
  now?(): number
}

export type Monitor = {
  /** Shows another server at once: no numbers until it answers. '' when none is chosen. */
  follow(target: string, snapshot?: Snapshot): void
  /** Takes a result, whoever asked for it; one for another server is dropped. */
  accept(snapshot: Snapshot): void
  /** Starts a run when one is due. Called every few seconds, so sleep cannot delay it much. */
  check(): void
  target(): string | null
  redraw(): void
  stop(): void
}

export function createMonitor(options: MonitorOptions): Monitor {
  const now = options.now ?? Date.now
  let target: string | null = null
  let label = ''
  let latest: Snapshot | null = null
  let lastGoodAt: number | null = null
  let running: object | null = null
  let dueAt = 0
  let failures = 0
  let logged: string | null = null
  let stopped = false
  let drawn = ''

  const draw = () => {
    const next = !target
      ? noServerItem(options.text())
      : latest
        ? statusItem(options.text(), label, latest, lastGoodAt)
        : loadingItem(options.text(), label)
    const key = JSON.stringify(next)
    if (stopped || key === drawn) return
    drawn = key
    options.update(next)
  }

  const accept = (snapshot: Snapshot) => {
    if (stopped || !target || snapshot.target !== target) return
    latest = snapshot
    if (snapshot.server) {
      lastGoodAt = snapshot.at
      failures = 0
    }
    // The reason code only: ssh's own message could carry a server banner.
    if (snapshot.failure && snapshot.failure !== logged) {
      options.log(`refresh failed: ${snapshot.failure}`)
    }
    logged = snapshot.failure
    dueAt = now() + REFRESH_MS * 2 ** Math.min(failures, MAX_DOUBLINGS)
    draw()
  }

  const start = async (takeOver: boolean) => {
    if (!target || stopped) return
    const mine = {}
    running = mine
    try {
      const snapshot = await options.refresh(target, takeOver)
      if (running !== mine) return
      accept(snapshot)
      if (snapshot.failure) failures++
    } catch {
      // Stopped for another server's run, or the worker is ending: try again on the usual beat.
      if (running === mine) dueAt = now() + REFRESH_MS
    } finally {
      if (running === mine) running = null
    }
  }

  return {
    accept,
    target: () => target,
    redraw: () => {
      if (target !== null) draw()
    },
    follow(next, snapshot) {
      if (stopped || next === target) return
      target = next
      label = parseTarget(next)?.host ?? next
      latest = null
      lastGoodAt = null
      logged = null
      failures = 0
      running = null
      draw()
      if (!next) return
      // A VM that was just tested has its first result already.
      if (snapshot) accept(snapshot)
      else void start(true)
      void options.label(next).then(
        (name) => {
          if (target !== next) return
          label = name
          draw()
        },
        () => {}
      )
    },
    check() {
      if (latest && !latest.failure && now() - latest.at > STALE_MS) {
        latest = null
        draw()
      }
      if (!running && now() >= dueAt) void start(false)
    },
    stop() {
      stopped = true
    }
  }
}
