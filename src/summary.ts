// The status bar item for one server. Pure, so every state is tested without Orca.
import { clock } from './format.ts'
import type { Container, PortRow, Snapshot } from './protocol.ts'
import type { Messages } from './text.ts'

export type StatusItem = {
  text: string
  tone: 'neutral' | 'warning' | 'danger'
  icon: 'activity' | 'warning' | 'error'
  tooltip: string
}

const MAX_TEXT = 64
const MAX_TOOLTIP = 256
const MAX_LABEL = 22

export const isBroken = (row: PortRow) => row.state === 'dead' || row.state === 'inactive'
export const isUnwell = (container: Container) =>
  container.health === 'unhealthy' || container.state === 'restarting' || container.state === 'dead'

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text

const item = (
  label: string,
  parts: string[],
  tone: StatusItem['tone'],
  tooltip: string[]
): StatusItem => ({
  text: cut([cut(label, MAX_LABEL), ...parts].join(' · '), MAX_TEXT),
  tone,
  icon: tone === 'danger' ? 'error' : tone === 'warning' ? 'warning' : 'activity',
  tooltip: cut(tooltip.join(' '), MAX_TOOLTIP)
})

export const noServerItem = (t: Messages) =>
  item(t.noServer, [], 'neutral', [t.status.noServerHelp])

export const loadingItem = (t: Messages, label: string) =>
  item(label, [t.status.reading], 'neutral', [t.status.readingHelp])

/** `lastGoodAt` is when the server last answered; its numbers are never repeated here. */
export function statusItem(
  t: Messages,
  label: string,
  snapshot: Snapshot,
  lastGoodAt: number | null
): StatusItem {
  const { server, failure, missing } = snapshot
  if (failure || !server) {
    const reason = failure ?? 'probe_failed'
    return item(label, [t.shortFailure[reason]], 'danger', [
      t.failure[reason],
      `${t.triedAt(clock(snapshot.at))}.`,
      ...(lastGoodAt === null ? [] : [t.status.lastRead(clock(lastGoodAt))])
    ])
  }
  const broken = snapshot.ports.filter(isBroken)
  const unwell = (server.containers ?? []).filter(isUnwell)
  // Without both sides nothing can be called forwarded.
  const unknownPorts = missing.includes('tunnels') || missing.includes('ports')
  const forwarded = snapshot.ports.filter((row) => row.state === 'forwarded').length
  const parts = [t.status.ports(unknownPorts ? null : forwarded)]
  const { memTotal, memAvailable } = server.host
  if (memTotal && memAvailable !== null) {
    parts.push(`RAM ${Math.round(((memTotal - memAvailable) / memTotal) * 100)}%`)
  }
  if (broken.length > 0 && unwell.length > 0) {
    parts.push(t.status.problems(broken.length + unwell.length))
  } else if (broken.length > 0) parts.push(t.status.brokenPorts(broken.length))
  else if (unwell.length > 0) parts.push(t.status.unwell(unwell.length))

  const tooltip = [`${t.updatedAt(clock(snapshot.at))}.`]
  if (broken.length > 0) {
    tooltip.push(t.status.brokenList(broken.map((row) => row.localPort).join(', ')))
  }
  if (unwell.length > 0) {
    tooltip.push(t.status.unwellList(unwell.map((container) => container.name).join(', ')))
  }
  if (missing.length > 0) tooltip.push(t.notRead(missing.map((name) => t.missing[name]).join(', ')))
  const tone = broken.length + unwell.length > 0 ? 'danger' : missing.length > 0 ? 'warning' : 'neutral'
  return item(label, parts, tone, tooltip)
}
