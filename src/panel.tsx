// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  Collapsible,
  EmptyState,
  env,
  Field,
  Heading,
  IconButton,
  Input,
  KeyValue,
  Link,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  settings,
  Skeleton,
  Spinner,
  Stack,
  Table,
  Text,
  type KeyValueItem,
  type OrcaNode,
  type PanelContext,
  type Tone
} from 'orca'
import { bytes, clock, cpu, decimal, duration, longDuration } from './format.ts'
import type {
  Container,
  HostEntry,
  HostList,
  HostStats,
  PortRow,
  Process,
  ServerData,
  Snapshot
} from './protocol.ts'
import { isBroken, isUnwell } from './summary.ts'
import { isPlainTarget, type VmField, type VmInput } from './target.ts'
import { MESSAGES, pickLanguage, type Messages } from './text.ts'

const REFRESH_MS = 10_000

const hosts = atom<HostEntry[]>([])
/** What ssh is given; null until the worker has read the saved choice, '' when there is none. */
const selected = atom<string | null>(null)
const latest = atom<Snapshot | null>(null)
/** The selected server's last answer, shown with a notice while it cannot be reached. */
const lastGood = atom<{ at: number; server: ServerData } | null>(null)
const busy = atom(false)
const workerError = atom(false)
const saveError = atom(false)
/** The text of the "other server" field; null while it is closed. */
const typed = atom<string | null>(null)
const typedInvalid = atom(false)

type VmForm = VmInput & { typing: boolean }
/** The "VM through a jump host" form; null while it is closed. */
const form = atom<VmForm | null>(null)
const formError = atom<{ field: VmField } | { exists: string } | null>(null)
/** The result of testing what the form holds now, when it did not connect. */
const tested = atom<Snapshot | null>(null)
const testing = atom(false)
/** The saved VM whose removal is being confirmed. */
const removing = atom<string | null>(null)
let test: AbortController | null = null

/** The Language setting; null until it is read, so no text flashes in the wrong language. */
const language = atom<string | null>(null)
const words = (): Messages => MESSAGES[pickLanguage(read(language), env.locale)]

async function readLanguage(): Promise<void> {
  const value = await settings.get('language').catch(() => undefined)
  set(language, typeof value === 'string' ? value : 'auto')
}

let base = ''
let running: AbortController | null = null
let starting = false
let finishedAt = 0
/** Rises with each switch, so an answer that started before it is dropped. */
let switches = 0
/** The next refresh is the first for its server. */
let switched = false
let saving: Promise<void> = Promise.resolve()

/** Clears everything about the previous server at once and stops its refresh. */
function show(target: string): void {
  switches++
  switched = true
  running?.abort()
  running = null
  finishedAt = 0
  set(busy, false)
  set(selected, target)
  set(latest, null)
  set(lastGood, null)
  set(workerError, false)
  set(removing, null)
}

async function loadHosts(): Promise<void> {
  const started = switches
  const answer = await plugin.request('monitor.hosts')
  // The saved choice counts on start and when Settings names another default, not over a switch.
  const follow = read(selected) === null || answer.base !== base
  set(hosts, answer.hosts)
  base = answer.base
  if (follow && started === switches) show(answer.selected)
}

async function start(): Promise<void> {
  starting = true
  set(busy, true)
  try {
    await loadHosts()
  } catch {
    set(workerError, true)
    set(busy, false)
    finishedAt = Date.now()
  } finally {
    starting = false
  }
  await refresh()
}

async function refresh(): Promise<void> {
  const target = read(selected)
  if (running || test || !target) return
  const mine = new AbortController()
  running = mine
  set(busy, true)
  try {
    const options = { signal: mine.signal, timeoutMs: 90_000 }
    const input = { target, switched, locale: env.locale }
    switched = false
    const snapshot = await plugin.request('monitor.refresh', input, options)
    if (running !== mine) return
    set(latest, snapshot)
    set(workerError, false)
    if (snapshot.server) set(lastGood, { at: snapshot.at, server: snapshot.server })
  } catch {
    if (running === mine) set(workerError, true)
  } finally {
    if (running === mine) {
      running = null
      finishedAt = Date.now()
      set(busy, false)
    }
  }
}

/** The refresh button: also picks up edits to ~/.ssh/config. */
async function reload(): Promise<void> {
  if (read(selected) === null) return start()
  await Promise.all([refresh(), loadHosts().catch(() => {})])
}

async function choose(target: string): Promise<void> {
  set(typed, null)
  closeForm()
  if (target === read(selected)) return
  show(target)
  // One after another, so the last choice is the one that stays.
  saving = saving
    .then(() => settings.set('selected', { target, base }))
    .then(
      () => set(saveError, false),
      () => set(saveError, true)
    )
  const listed = read(hosts).some((host) => host.names.includes(target))
  await Promise.all([refresh(), saving.then(() => (listed ? undefined : loadHosts().catch(() => {})))])
}

function closeForm(): void {
  set(form, null)
  editForm({})
}

/** A changed form has not been tested. */
function editForm(change: Partial<VmForm>): void {
  test?.abort()
  test = null
  set(testing, false)
  set(tested, null)
  set(formError, null)
  const current = read(form)
  if (current) set(form, { ...current, ...change })
}

const vmInput = ({ jump, address, port, name }: VmForm): VmInput => ({ jump, address, port, name })

function refused(answer: object): boolean {
  if ('error' in answer) set(formError, { field: answer.error as VmField })
  else if ('exists' in answer) set(formError, { exists: String(answer.exists) })
  else return false
  return true
}

async function testVm(): Promise<void> {
  const values = read(form)
  if (!values || test) return
  editForm({})
  const mine = new AbortController()
  test = mine
  // One connection at a time: the shown server's refresh gives way to the test.
  running?.abort()
  running = null
  switched = true
  set(busy, false)
  set(testing, true)
  let result: Snapshot | null = null
  try {
    const options = { signal: mine.signal, timeoutMs: 90_000 }
    const answer = await plugin.request('monitor.testVm', vmInput(values), options)
    if (test !== mine) return
    if (refused(answer) || !('snapshot' in answer)) return
    result = answer.snapshot
    if (result.failure) set(tested, result)
  } catch {
    if (test === mine) set(workerError, true)
  } finally {
    if (test === mine) {
      test = null
      finishedAt = 0
      set(testing, false)
    }
  }
  if (result && !result.failure) await saveVm(result)
}

/** Saves and shows the VM, with the test's result as its first data. */
async function saveVm(result: Snapshot): Promise<void> {
  const values = read(form)
  if (!values) return
  const answer = await plugin.request('monitor.saveVm', vmInput(values)).catch(() => null)
  if (!answer) return set(saveError, true)
  if (refused(answer) || !('hosts' in answer)) return
  adopt(answer)
  closeForm()
  if (result.target !== answer.selected) return refresh()
  set(latest, result)
  if (result.server) set(lastGood, { at: result.at, server: result.server })
  finishedAt = Date.now()
}

/** The worker has saved a new choice. */
function adopt(answer: HostList): void {
  set(saveError, false)
  set(hosts, answer.hosts)
  base = answer.base
  if (answer.selected !== read(selected)) show(answer.selected)
}

async function removeVm(target: string): Promise<void> {
  set(removing, null)
  const answer = await plugin.request('monitor.removeVm', { target }).catch(() => null)
  if (!answer) return set(saveError, true)
  adopt(answer)
  await refresh()
}

export function setup(ctx: PanelContext): () => void {
  // The next run starts 10 s after the last one ended, and only while the panel is visible.
  const tick = () => {
    if (!read(ctx.visible) || running || starting || test || Date.now() - finishedAt < REFRESH_MS) return
    void (read(selected) === null ? start() : refresh())
  }
  const timer = setInterval(tick, 1000)
  ctx.subscriptions.push(
    settings.onDidChange(({ key }) => {
      if (key === 'target') void loadHosts().then(tick, () => {})
      if (key === 'language') void readLanguage()
    })
  )
  void readLanguage()
  tick()
  return () => {
    clearInterval(timer)
    running?.abort()
    running = null
    test?.abort()
    test = null
    starting = false
    finishedAt = 0
  }
}

const level = (value: number, warning: number, danger: number): Tone | undefined =>
  value >= danger ? 'danger' : value >= warning ? 'warning' : undefined

function hostItems(t: Messages, host: HostStats): KeyValueItem[] {
  const usage = (total: number, used: number, warning: number, danger: number) => {
    const percent = Math.round((used / total) * 100)
    const tone = level(percent, warning, danger)
    const value = `${bytes(t, used)} / ${bytes(t, total)} (${percent}%)`
    return { value, ...(tone && { tone }) }
  }
  const items: KeyValueItem[] = []
  if (host.load) {
    const tone = host.cores ? level(host.load[0] / host.cores, 1, 1.5) : undefined
    const load = decimal(t, host.load[0], 2)
    const value = host.cores ? t.loadOf(load, host.cores) : load
    items.push({ label: t.load, value, ...(tone && { tone }) })
  } else items.push({ label: t.load, value: t.unknownValue })
  items.push(
    host.memTotal && host.memAvailable !== null
      ? { label: 'RAM', ...usage(host.memTotal, host.memTotal - host.memAvailable, 80, 90) }
      : { label: 'RAM', value: t.unknownValue }
  )
  if (host.memAvailable !== null) {
    items.push({ label: t.ramAvailable, value: bytes(t, host.memAvailable) })
  }
  if (host.swapTotal === 0) items.push({ label: 'Swap', value: t.none })
  else if (host.swapTotal && host.swapFree !== null) {
    items.push({ label: 'Swap', ...usage(host.swapTotal, host.swapTotal - host.swapFree, 80, 95) })
  } else items.push({ label: 'Swap', value: t.unknownValue })
  for (const disk of host.disks ?? []) {
    const tone = level(disk.percent, 85, 95)
    const value = `${bytes(t, disk.usedBytes)} / ${bytes(t, disk.totalBytes)} (${disk.percent}%)`
    items.push({ label: `${t.disk} ${disk.mount}`, value, ...(tone && { tone }) })
  }
  if (!host.disks) items.push({ label: t.disk, value: t.unknownValue })
  items.push({
    label: t.uptime,
    value: host.uptimeSec === null ? t.unknownValue : longDuration(t, host.uptimeSec)
  })
  return items
}

const owner = (t: Messages, row: PortRow) =>
  row.owners.length > 0 ? row.owners.join(', ') : t.unknownOwner
const route = (row: PortRow) => `${row.localPort} → ${row.remotePort ?? '?'}`

/** What is wrong or unusual about a tunnel; `forwarded` rows show their owner instead. */
function tunnelNote(t: Messages, row: PortRow): { text: string; tone: Tone } {
  switch (row.state) {
    case 'dead':
      return { text: t.tunnel.dead, tone: 'danger' }
    case 'inactive':
      return { text: t.tunnel.inactive, tone: 'warning' }
    case 'external':
      return { text: t.tunnel.external(row.remoteHost ?? '?'), tone: 'neutral' }
    case 'unmapped':
      return { text: t.tunnel.unmapped, tone: 'neutral' }
    default:
      return { text: t.tunnel.unverified, tone: 'warning' }
  }
}

function TunnelRow({ row }: { row: PortRow }) {
  const t = words()
  const note = row.state === 'forwarded' ? null : tunnelNote(t, row)
  return (
    <ListItem>
      <Row gap="sm" justify="between" wrap>
        {row.url ? (
          <Link href={row.url}>{route(row)}</Link>
        ) : (
          <Text weight="medium">{route(row)}</Text>
        )}
        {note ? (
          <Text size="xs" tone={note.tone}>
            {note.text}
          </Text>
        ) : (
          <Text size="xs" muted>
            {owner(t, row)}
          </Text>
        )}
      </Row>
    </ListItem>
  )
}

function Ports({ snapshot }: { snapshot: Snapshot }) {
  const t = words()
  const tunnels = snapshot.ports.filter((row) => row.localPort !== null)
  const rest = snapshot.ports.filter((row) => row.localPort === null)
  const broken = tunnels.filter(isBroken)
  const sorted = [...broken, ...tunnels.filter((row) => !broken.includes(row))]
  const noTunnels = snapshot.missing.includes('tunnels')
  return (
    <Stack gap="sm">
      <Row gap="xs">
        <Heading level={3}>{t.forwardedPorts}</Heading>
        <Badge>{tunnels.length}</Badge>
        {broken.length > 0 ? <Badge tone="danger">{t.brokenCount(broken.length)}</Badge> : null}
      </Row>
      {noTunnels ? (
        <Text size="xs" tone="warning">
          {t.tunnelsUnread}
        </Text>
      ) : tunnels.length === 0 ? (
        <Text size="xs" muted>
          {t.noTunnels}
        </Text>
      ) : (
        <List label={t.forwardedPorts}>
          {sorted.map((row) => (
            <TunnelRow key={row.key} row={row} />
          ))}
        </List>
      )}
      {snapshot.missing.includes('ports') ? (
        <Text size="xs" tone="warning">
          {snapshot.server?.absent.includes('ss') ? t.noSs : t.portsUnread}
        </Text>
      ) : null}
      {rest.length > 0 ? (
        <Collapsible
          title={noTunnels ? t.listening(rest.length) : t.notForwarded(rest.length)}
          defaultOpen
        >
          <Table
            label={t.notForwardedTable}
            // Every row: a scrolling table shows no sign that it hides some, so the count looks wrong.
            maxHeight="none"
            columns={[
              { key: 'port', label: t.port, width: 'xs' },
              { key: 'owner', label: t.owner }
            ]}
            rows={rest.map((row) => ({
              key: row.key,
              cells: {
                port: row.remotePort,
                owner: row.exposed ? t.exposed(owner(t, row)) : owner(t, row)
              }
            }))}
          />
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function containerTone(container: Container): Tone {
  if (isUnwell(container)) return 'danger'
  if (container.health === 'starting' || container.state === 'paused') return 'warning'
  return container.state === 'running' ? 'success' : 'neutral'
}

function containerBadge(container: Container): keyof Messages['badge'] {
  if (container.state === 'restarting') return 'restarting'
  if (container.state === 'dead') return 'dead'
  if (container.state === 'paused') return 'paused'
  if (container.state !== 'running') return 'stopped'
  if (container.health === 'unhealthy') return 'unhealthy'
  if (container.health === 'starting') return 'starting'
  return container.health === 'healthy' ? 'healthy' : 'running'
}

const TONE_ORDER: Tone[] = ['danger', 'warning', 'success', 'neutral']

function Docker({ server }: { server: ServerData }) {
  const t = words()
  const { containers } = server
  const sorted = [...(containers ?? [])].sort(
    (a, b) =>
      TONE_ORDER.indexOf(containerTone(a)) - TONE_ORDER.indexOf(containerTone(b)) ||
      a.name.localeCompare(b.name)
  )
  const bad = sorted.filter((container) => containerTone(container) === 'danger').length
  return (
    <Stack gap="sm">
      <Row gap="xs">
        <Heading level={3}>Docker</Heading>
        {containers ? <Badge>{containers.length}</Badge> : null}
        {bad > 0 ? <Badge tone="danger">{t.problemCount(bad)}</Badge> : null}
      </Row>
      {!containers && server.absent.includes('docker') ? (
        <Text size="xs" muted>
          {t.noDocker}
        </Text>
      ) : !containers ? (
        <Text size="xs" tone="warning">
          {t.dockerSilent}
        </Text>
      ) : sorted.length === 0 ? (
        <Text size="xs" muted>
          {t.noContainers}
        </Text>
      ) : (
        <List label={t.containers}>
          {sorted.map((container) => (
            <ListItem key={container.name}>
              <Stack gap="none">
                <Row gap="sm" justify="between">
                  <Text weight="medium" truncate>
                    {container.name}
                  </Text>
                  <Badge tone={containerTone(container)}>{t.badge[containerBadge(container)]}</Badge>
                </Row>
                <Text size="xs" muted>
                  {[
                    t.dockerStatus(container.state, container.status),
                    container.ports.length > 0 ? t.containerPorts(container.ports.join(', ')) : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </Stack>
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  )
}

function Processes(props: {
  title: string
  measure: string
  list: Process[] | null
  value: (process: Process) => string
}): OrcaNode {
  const t = words()
  return (
    <Stack gap="sm">
      <Heading level={3}>{props.title}</Heading>
      {props.list ? (
        <Table
          label={props.title}
          columns={[
            { key: 'name', label: t.name },
            { key: 'value', label: props.measure, align: 'end', width: 'xs' },
            { key: 'uptime', label: t.running, align: 'end', width: 'xs' },
            { key: 'pid', label: 'PID', align: 'end', width: 'xs' }
          ]}
          rows={props.list.map((process) => ({
            key: String(process.pid),
            cells: {
              name: process.name,
              value: props.value(process),
              uptime: duration(t, process.uptimeSec),
              pid: String(process.pid)
            }
          }))}
        />
      ) : (
        <Text size="xs" tone="warning">
          {t.processesUnread}
        </Text>
      )}
    </Stack>
  )
}

/** Why a server could not be read and, for a host key, the command that shows it. */
function Failure({ snapshot }: { snapshot: Snapshot }) {
  const t = words()
  if (!snapshot.failure) return null
  return (
    <Stack gap="xs">
      <Text size="xs">{t.failure[snapshot.failure]}</Text>
      {snapshot.command ? <Text size="xs">{t.hostKeyHelp}</Text> : null}
      {snapshot.command ? <Code block>{snapshot.command}</Code> : null}
    </Stack>
  )
}

function Notices({ snapshot }: { snapshot: Snapshot | null }): OrcaNode {
  const t = words()
  const old = read(lastGood)
  return (
    <>
      {read(workerError) ? (
        <Callout tone="danger" title={t.workerSilent}>
          {t.workerSilentHelp}
        </Callout>
      ) : null}
      {snapshot?.failure ? (
        <Callout tone="danger" title={t.unreadable}>
          <Failure snapshot={snapshot} />
          {old ? (
            <Text size="xs">{t.oldData(clock(old.at))}</Text>
          ) : null}
        </Callout>
      ) : snapshot && snapshot.missing.length > 0 ? (
        <Callout tone="warning" title={t.partial}>
          <Text size="xs">{t.notRead(snapshot.missing.map((name) => t.missing[name]).join(', '))}</Text>
        </Callout>
      ) : null}
    </>
  )
}

const OTHER = ' other' // Not a valid target, so it cannot be a server's.

const ADD_VM = ' add-vm'

/** "↳" marks a server behind the jump host above it, or behind the one named. */
function optionLabel(t: Messages, host: HostEntry): string {
  const parts = host.label === host.address ? [host.address] : [host.label, host.address]
  if (host.via === null) return parts.join(' · ')
  const [name, ...rest] = parts
  return `↳ ${[name, t.via(host.via), ...rest].join(' · ')}`
}

const currentHost = (): HostEntry | undefined => {
  const target = read(selected)
  return read(hosts).find((host) => target !== null && host.names.includes(target))
}

function Picker(): OrcaNode {
  const t = words()
  const target = read(selected)
  const entry = currentHost()
  const options = read(hosts).map((host) => ({ value: host.target, label: optionLabel(t, host) }))
  if (target && !entry) options.push({ value: target, label: target })
  return (
    <Select
      label={t.server}
      labelHidden
      placeholder={t.chooseServer}
      value={entry?.target ?? target ?? ''}
      disabled={target === null}
      options={[
        ...options,
        { value: OTHER, label: t.enterOther },
        { value: ADD_VM, label: t.addVm }
      ]}
      onChange={(value) => {
        if (value === ADD_VM) {
          set(typed, null)
          set(form, { jump: '', address: '', port: '', name: '', typing: false })
          return editForm({})
        }
        if (value !== OTHER) return choose(value)
        closeForm()
        set(typedInvalid, false)
        set(typed, '')
      }}
    />
  )
}

const EXAMPLE = `Host dev-server
  HostName 192.0.2.10
  User dev`

/** How a server gets into the picker. */
function Guide({ open }: { open: boolean }) {
  const t = words()
  return (
    <Collapsible title={t.guide} defaultOpen={open}>
      <Stack gap="sm">
        <Text size="xs">{t.guideConfig}</Text>
        <Code block>{EXAMPLE}</Code>
        <Text size="xs">{t.guideKey}</Text>
        <Code block>ssh-copy-id dev-server</Code>
        <Text size="xs">{t.guideTest}</Text>
        <Code block>ssh dev-server</Code>
        <Text size="xs">{t.guideChoose}</Text>
      </Stack>
    </Collapsible>
  )
}

function OtherServer({ text }: { text: string }) {
  const t = words()
  const submit = (value: string) => {
    const target = value.trim()
    if (isPlainTarget(target)) return choose(target)
    set(typedInvalid, true)
  }
  return (
    <Field
      label={t.otherServer}
      {...(read(typedInvalid) && { error: t.otherInvalid })}
    >
      <Input
        label={t.otherAddress}
        labelHidden
        placeholder="user@host"
        maxLength={255}
        value={text}
        invalid={read(typedInvalid)}
        onChange={(value) => {
          set(typed, value)
          set(typedInvalid, false)
        }}
        onSubmit={submit}
      />
      <Row gap="xs">
        <Button size="xs" onPress={() => submit(read(typed) ?? '')}>
          {t.view}
        </Button>
        <Button size="xs" variant="ghost" onPress={() => set(typed, null)}>
          {t.cancel}
        </Button>
      </Row>
    </Field>
  )
}

const TYPE_JUMP = ' type'

function VmFields({ values }: { values: VmForm }) {
  const t = words()
  const problem = read(formError)
  const failed = read(tested)
  const wrong = problem && 'field' in problem ? problem.field : null
  const error = (field: VmField) => (wrong === field ? { error: t.vmError[field] } : {})
  const jumps = read(hosts).filter((host) => host.saved === null)
  const text = (field: VmField, label: string, placeholder: string) => (
    <Field label={label} {...error(field)}>
      <Input
        label={label}
        labelHidden
        placeholder={placeholder}
        maxLength={255}
        value={values[field]}
        invalid={wrong === field}
        onChange={(value) => editForm({ [field]: value })}
        onSubmit={testVm}
      />
    </Field>
  )
  return (
    <Card title={t.vmTitle} description={t.vmHelp}>
      <Stack gap="sm">
        <Field label={t.jumpHost} {...(values.typing ? {} : error('jump'))}>
          <Select
            label={t.jumpHost}
            labelHidden
            placeholder={t.chooseJump}
            value={values.typing ? TYPE_JUMP : values.jump}
            options={[
              ...jumps.map((host) => ({ value: host.target, label: optionLabel(t, host) })),
              { value: TYPE_JUMP, label: t.typeJump }
            ]}
            onChange={(value) =>
              value === TYPE_JUMP
                ? editForm({ typing: true, jump: '' })
                : editForm({ typing: false, jump: value })
            }
          />
        </Field>
        {values.typing ? text('jump', t.jumpAddress, 'user@jump-host') : null}
        {text('address', t.vmAddress, 'user@10.0.0.5')}
        {text('port', t.vmPort, '22')}
        {text('name', t.vmName, 'build-vm')}
        {problem && 'exists' in problem ? (
          <Text size="xs" tone="danger">
            {t.vmExists(problem.exists)}
          </Text>
        ) : null}
        {failed ? (
          <Callout tone="danger" title={t.notConnected}>
            <Failure snapshot={failed} />
          </Callout>
        ) : null}
        {read(testing) ? <Spinner label={t.testing} /> : null}
        <Row gap="xs" wrap>
          <Button size="xs" disabled={read(testing)} onPress={testVm}>
            {failed ? t.testAgain : t.testAndSave}
          </Button>
          {failed ? (
            <Button size="xs" variant="outline" onPress={() => saveVm(failed)}>
              {t.saveAnyway}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onPress={closeForm}>
            {t.cancel}
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function ConfirmRemoval({ host }: { host: HostEntry }) {
  const t = words()
  const { saved } = host
  if (saved === null || read(removing) !== saved) return null
  return (
    <Callout tone="warning" title={t.removeVm}>
      <Text size="xs">{t.removeAsk(host.label)}</Text>
      <Row gap="xs">
        <Button size="xs" tone="danger" onPress={() => removeVm(saved)}>
          {t.remove}
        </Button>
        <Button size="xs" variant="ghost" onPress={() => set(removing, null)}>
          {t.cancel}
        </Button>
      </Row>
    </Callout>
  )
}

export default function Panel() {
  const t = words()
  const snapshot = read(latest)
  const loading = read(busy)
  const text = read(typed)
  const vm = read(form)
  const host = currentHost()
  const server = snapshot?.server ?? (snapshot ? (read(lastGood)?.server ?? null) : null)
  if (read(language) === null) return <Skeleton lines={6} label="Server Monitor" />
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" gap="sm">
          <Picker />
          {host?.saved ? (
            <IconButton
              icon="delete"
              label={t.removeVm}
              onPress={() => set(removing, host.saved)}
            />
          ) : null}
          <IconButton
            icon="refresh"
            label={loading ? t.refreshing : t.refresh}
            disabled={loading}
            onPress={reload}
          />
        </Row>
        <Text size="xs" muted>
          {[
            snapshot
              ? (snapshot.failure ? t.triedAt : t.updatedAt)(clock(snapshot.at))
              : loading
                ? t.connecting
                : '',
            host?.via ? t.via(host.via) : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {host ? <ConfirmRemoval host={host} /> : null}
        {read(saveError) ? (
          <Text size="xs" tone="warning">
            {t.saveFailed}
          </Text>
        ) : null}
        {text !== null ? <OtherServer text={text} /> : null}
        {text !== null ? <Guide open={false} /> : null}
        {vm ? <VmFields values={vm} /> : null}
      </Stack>
      <Notices snapshot={snapshot} />
      {!snapshot && loading ? <Skeleton lines={6} label={t.loading} /> : null}
      {read(selected) === '' ? (
        <>
          <EmptyState
            title={t.noServer}
            description={t.noServerHelp}
          />
          {text === null && !vm ? <Guide open /> : null}
        </>
      ) : !snapshot && !loading && !read(workerError) ? (
        <EmptyState title={t.noData} description={t.noDataHelp} />
      ) : null}
      {server ? <KeyValue label={t.resources} items={hostItems(t, server.host)} /> : null}
      {snapshot && snapshot.failure !== 'invalid_target' ? <Ports snapshot={snapshot} /> : null}
      {server ? (
        <>
          <Docker server={server} />
          <Processes
            title={t.topCpu}
            measure="CPU"
            list={server.topCpu}
            value={(process) => cpu(t, process.cpu ?? 0)}
          />
          <Text size="xs" muted>
            {server.os === 'macos' ? t.cpuNoteMac : t.cpuNoteLinux}
          </Text>
          <Processes
            title={t.topRam}
            measure="RAM"
            list={server.topMem}
            value={(process) => bytes(t, process.rssBytes)}
          />
        </>
      ) : null}
    </Stack>
  )
}
