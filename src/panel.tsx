// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Code,
  Collapsible,
  EmptyState,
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
  Stack,
  Table,
  Text,
  type KeyValueItem,
  type OrcaNode,
  type PanelContext,
  type Tone
} from 'orca'
import {
  bytes,
  clock,
  cpu,
  dockerStatus,
  duration,
  FAILURE,
  load,
  longDuration,
  MISSING
} from './format.ts'
import type {
  Container,
  HostEntry,
  HostStats,
  PortRow,
  Process,
  ServerData,
  Snapshot
} from './protocol.ts'
import { isBroken, isUnwell } from './summary.ts'
import { isValidTarget } from './target.ts'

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
  if (running || !target) return
  const mine = new AbortController()
  running = mine
  set(busy, true)
  try {
    const options = { signal: mine.signal, timeoutMs: 60_000 }
    const input = { target, switched }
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

export function setup(ctx: PanelContext): () => void {
  // The next run starts 10 s after the last one ended, and only while the panel is visible.
  const tick = () => {
    if (!read(ctx.visible) || running || starting || Date.now() - finishedAt < REFRESH_MS) return
    void (read(selected) === null ? start() : refresh())
  }
  const timer = setInterval(tick, 1000)
  ctx.subscriptions.push(
    settings.onDidChange(({ key }) => {
      if (key === 'target') void loadHosts().then(tick, () => {})
    })
  )
  tick()
  return () => {
    clearInterval(timer)
    running?.abort()
    running = null
    starting = false
    finishedAt = 0
  }
}

const level = (value: number, warning: number, danger: number): Tone | undefined =>
  value >= danger ? 'danger' : value >= warning ? 'warning' : undefined

function hostItems(host: HostStats): KeyValueItem[] {
  const unknown = 'không đọc được'
  const usage = (total: number, used: number, warning: number, danger: number) => {
    const percent = Math.round((used / total) * 100)
    const tone = level(percent, warning, danger)
    return { value: `${bytes(used)} / ${bytes(total)} (${percent}%)`, ...(tone && { tone }) }
  }
  const items: KeyValueItem[] = []
  if (host.load) {
    const tone = host.cores ? level(host.load[0] / host.cores, 1, 1.5) : undefined
    const cores = host.cores ? ` / ${host.cores} nhân` : ''
    items.push({ label: 'Tải', value: `${load(host.load[0])}${cores}`, ...(tone && { tone }) })
  } else items.push({ label: 'Tải', value: unknown })
  items.push(
    host.memTotal && host.memAvailable !== null
      ? { label: 'RAM', ...usage(host.memTotal, host.memTotal - host.memAvailable, 80, 90) }
      : { label: 'RAM', value: unknown }
  )
  if (host.memAvailable !== null) {
    items.push({ label: 'RAM còn dùng được', value: bytes(host.memAvailable) })
  }
  if (host.swapTotal === 0) items.push({ label: 'Swap', value: 'không có' })
  else if (host.swapTotal && host.swapFree !== null) {
    items.push({ label: 'Swap', ...usage(host.swapTotal, host.swapTotal - host.swapFree, 80, 95) })
  } else items.push({ label: 'Swap', value: unknown })
  for (const disk of host.disks ?? []) {
    const tone = level(disk.percent, 85, 95)
    const value = `${bytes(disk.usedBytes)} / ${bytes(disk.totalBytes)} (${disk.percent}%)`
    items.push({ label: `Đĩa ${disk.mount}`, value, ...(tone && { tone }) })
  }
  if (!host.disks) items.push({ label: 'Đĩa', value: unknown })
  items.push({
    label: 'Hoạt động',
    value: host.uptimeSec === null ? unknown : longDuration(host.uptimeSec)
  })
  return items
}

const owner = (row: PortRow) => (row.owners.length > 0 ? row.owners.join(', ') : 'không rõ')
const route = (row: PortRow) => `${row.localPort} → ${row.remotePort ?? '?'}`

/** What is wrong or unusual about a tunnel; `forwarded` rows show their owner instead. */
function tunnelNote(row: PortRow): { text: string; tone: Tone } {
  switch (row.state) {
    case 'dead':
      return { text: 'không có gì chạy ở đầu kia', tone: 'danger' }
    case 'inactive':
      return { text: 'có khai báo, máy này chưa mở cổng', tone: 'warning' }
    case 'external':
      return { text: `tới ${row.remoteHost}`, tone: 'neutral' }
    case 'unmapped':
      return { text: 'không rõ cổng đích', tone: 'neutral' }
    default:
      return { text: 'chưa kiểm tra được đầu kia', tone: 'warning' }
  }
}

function TunnelRow({ row }: { row: PortRow }) {
  const note = row.state === 'forwarded' ? null : tunnelNote(row)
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
            {owner(row)}
          </Text>
        )}
      </Row>
    </ListItem>
  )
}

function Ports({ snapshot }: { snapshot: Snapshot }) {
  const tunnels = snapshot.ports.filter((row) => row.localPort !== null)
  const rest = snapshot.ports.filter((row) => row.localPort === null)
  const broken = tunnels.filter(isBroken)
  const sorted = [...broken, ...tunnels.filter((row) => !broken.includes(row))]
  const noTunnels = snapshot.missing.includes('tunnels')
  return (
    <Stack gap="sm">
      <Row gap="xs">
        <Heading level={3}>Cổng đang forward</Heading>
        <Badge>{tunnels.length}</Badge>
        {broken.length > 0 ? <Badge tone="danger">{`${broken.length} hỏng`}</Badge> : null}
      </Row>
      {noTunnels ? (
        <Text size="xs" tone="warning">
          Không đọc được SSH forward trên máy này.
        </Text>
      ) : tunnels.length === 0 ? (
        <Text size="xs" muted>
          Máy này không có SSH forward nào tới máy chủ.
        </Text>
      ) : (
        <List label="Cổng đang forward">
          {sorted.map((row) => (
            <TunnelRow key={row.key} row={row} />
          ))}
        </List>
      )}
      {snapshot.missing.includes('ports') ? (
        <Text size="xs" tone="warning">
          {snapshot.server?.absent.includes('ss')
            ? 'Máy chủ không có lệnh ss nên không xem được cổng.'
            : 'Không đọc được danh sách cổng trên máy chủ.'}
        </Text>
      ) : null}
      {rest.length > 0 ? (
        <Collapsible
          title={
            noTunnels ? `Đang nghe trên máy chủ (${rest.length})` : `Chưa forward (${rest.length})`
          }
          defaultOpen
        >
          <Table
            label="Cổng chưa forward"
            // Every row: a scrolling table shows no sign that it hides some, so the count looks wrong.
            maxHeight="none"
            columns={[
              { key: 'port', label: 'Cổng', width: 'xs' },
              { key: 'owner', label: 'Tiến trình / container' }
            ]}
            rows={rest.map((row) => ({
              key: row.key,
              cells: {
                port: row.remotePort,
                owner: row.exposed ? `${owner(row)} (mở ra mạng)` : owner(row)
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

function containerBadge(container: Container): string {
  if (container.state === 'restarting') return 'khởi động lại'
  if (container.state === 'dead') return 'hỏng'
  if (container.state === 'paused') return 'tạm dừng'
  if (container.state !== 'running') return 'dừng'
  if (container.health === 'unhealthy') return 'không khoẻ'
  if (container.health === 'starting') return 'đang khởi động'
  return container.health === 'healthy' ? 'khoẻ' : 'chạy'
}

const TONE_ORDER: Tone[] = ['danger', 'warning', 'success', 'neutral']

function Docker({ server }: { server: ServerData }) {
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
        {bad > 0 ? <Badge tone="danger">{`${bad} có vấn đề`}</Badge> : null}
      </Row>
      {!containers && server.absent.includes('docker') ? (
        <Text size="xs" muted>
          Máy chủ này không có lệnh docker.
        </Text>
      ) : !containers ? (
        <Text size="xs" tone="warning">
          Docker trên máy chủ không trả lời (chưa chạy hoặc không có quyền).
        </Text>
      ) : sorted.length === 0 ? (
        <Text size="xs" muted>
          Không có container nào.
        </Text>
      ) : (
        <List label="Container">
          {sorted.map((container) => (
            <ListItem key={container.name}>
              <Stack gap="none">
                <Row gap="sm" justify="between">
                  <Text weight="medium" truncate>
                    {container.name}
                  </Text>
                  <Badge tone={containerTone(container)}>{containerBadge(container)}</Badge>
                </Row>
                <Text size="xs" muted>
                  {[
                    dockerStatus(container.state, container.status),
                    container.ports.length > 0 ? `cổng ${container.ports.join(', ')}` : null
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
  return (
    <Stack gap="sm">
      <Heading level={3}>{props.title}</Heading>
      {props.list ? (
        <Table
          label={props.title}
          columns={[
            { key: 'name', label: 'Tên' },
            { key: 'value', label: props.measure, align: 'end', width: 'xs' },
            { key: 'uptime', label: 'Chạy', align: 'end', width: 'xs' },
            { key: 'pid', label: 'PID', align: 'end', width: 'xs' }
          ]}
          rows={props.list.map((process) => ({
            key: String(process.pid),
            cells: {
              name: process.name,
              value: props.value(process),
              uptime: duration(process.uptimeSec),
              pid: String(process.pid)
            }
          }))}
        />
      ) : (
        <Text size="xs" tone="warning">
          Không đọc được tiến trình.
        </Text>
      )}
    </Stack>
  )
}

function Notices({ snapshot }: { snapshot: Snapshot | null }): OrcaNode {
  const old = read(lastGood)
  return (
    <>
      {read(workerError) ? (
        <Callout tone="danger" title="Không lấy được dữ liệu">
          Plugin không trả lời. Bấm làm mới, hoặc xem log của plugin.
        </Callout>
      ) : null}
      {snapshot?.failure ? (
        <Callout tone="danger" title="Không đọc được máy chủ">
          <Text size="xs">{FAILURE[snapshot.failure]}</Text>
          {old ? (
            <Text size="xs">{`Tài nguyên, Docker và tiến trình bên dưới là dữ liệu cũ lúc ${clock(old.at)}.`}</Text>
          ) : null}
        </Callout>
      ) : snapshot && snapshot.missing.length > 0 ? (
        <Callout tone="warning" title="Thiếu một phần dữ liệu">
          <Text size="xs">{`Không đọc được: ${snapshot.missing.map((name) => MISSING[name]).join(', ')}.`}</Text>
        </Callout>
      ) : null}
    </>
  )
}

const OTHER = ' other' // Not a valid target, so it cannot be a server's.

function Picker(): OrcaNode {
  const target = read(selected)
  const list = read(hosts)
  const entry = list.find((host) => target !== null && host.names.includes(target))
  const options = list.map((host) => ({
    value: host.target,
    label: host.label === host.address ? host.address : `${host.label} · ${host.address}`
  }))
  if (target && !entry) options.push({ value: target, label: target })
  return (
    <Select
      label="Máy chủ"
      labelHidden
      placeholder="Chọn máy chủ"
      value={entry?.target ?? target ?? ''}
      disabled={target === null}
      options={[...options, { value: OTHER, label: 'Nhập máy khác…' }]}
      onChange={(value) => {
        if (value !== OTHER) return choose(value)
        set(typedInvalid, false)
        set(typed, '')
      }}
    />
  )
}

const EXAMPLE = `Host may-dev
  HostName 192.0.2.10
  User dev`

/** How a server gets into the picker. */
function Guide({ open }: { open: boolean }) {
  return (
    <Collapsible title="Cách thêm máy chủ" defaultOpen={open}>
      <Stack gap="sm">
        <Text size="xs">1. Thêm máy vào ~/.ssh/config trên máy này:</Text>
        <Code block>{EXAMPLE}</Code>
        <Text size="xs">2. Nếu máy chủ còn hỏi mật khẩu, chép khoá SSH của bạn lên:</Text>
        <Code block>ssh-copy-id may-dev</Code>
        <Text size="xs">3. Thử trong terminal. Phải vào được mà không hỏi gì:</Text>
        <Code block>ssh may-dev</Code>
        <Text size="xs">4. Bấm nút làm mới ở trên rồi chọn máy trong danh sách.</Text>
      </Stack>
    </Collapsible>
  )
}

function OtherServer({ text }: { text: string }) {
  const submit = (value: string) => {
    const target = value.trim()
    if (isValidTarget(target)) return choose(target)
    set(typedInvalid, true)
  }
  return (
    <Field
      label="Máy khác"
      {...(read(typedInvalid) && { error: 'Nhập user@host hoặc tên trong ~/.ssh/config.' })}
    >
      <Input
        label="Địa chỉ máy khác"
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
          Xem
        </Button>
        <Button size="xs" variant="ghost" onPress={() => set(typed, null)}>
          Huỷ
        </Button>
      </Row>
    </Field>
  )
}

export default function Panel() {
  const snapshot = read(latest)
  const loading = read(busy)
  const text = read(typed)
  const server = snapshot?.server ?? (snapshot ? (read(lastGood)?.server ?? null) : null)
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" gap="sm">
          <Picker />
          <IconButton
            icon="refresh"
            label={loading ? 'Đang làm mới' : 'Làm mới'}
            disabled={loading}
            onPress={reload}
          />
        </Row>
        <Text size="xs" muted>
          {snapshot
            ? `${snapshot.failure ? 'Thử lúc' : 'Cập nhật lúc'} ${clock(snapshot.at)}`
            : loading
              ? 'Đang kết nối…'
              : ''}
        </Text>
        {read(saveError) ? (
          <Text size="xs" tone="warning">
            Không lưu được lựa chọn; lần mở sau sẽ về máy cũ.
          </Text>
        ) : null}
        {text !== null ? <OtherServer text={text} /> : null}
        {text !== null ? <Guide open={false} /> : null}
      </Stack>
      <Notices snapshot={snapshot} />
      {!snapshot && loading ? <Skeleton lines={6} label="Đang tải dữ liệu máy chủ" /> : null}
      {read(selected) === '' ? (
        <>
          <EmptyState
            title="Chưa chọn máy chủ"
            description="Chọn một máy ở trên. Danh sách lấy từ ~/.ssh/config."
          />
          {text === null ? <Guide open /> : null}
        </>
      ) : !snapshot && !loading && !read(workerError) ? (
        <EmptyState title="Chưa có dữ liệu" description="Bấm làm mới để đọc máy chủ." />
      ) : null}
      {server ? <KeyValue label="Tài nguyên" items={hostItems(server.host)} /> : null}
      {snapshot && snapshot.failure !== 'invalid_target' ? <Ports snapshot={snapshot} /> : null}
      {server ? (
        <>
          <Docker server={server} />
          <Processes
            title="CPU nhiều nhất"
            measure="CPU"
            list={server.topCpu}
            value={(process) => cpu(process.cpu ?? 0)}
          />
          <Text size="xs" muted>
            {server.os === 'macos'
              ? '100% là một nhân, trung bình gần đây do macOS tính.'
              : '100% là một nhân, đo trong khoảng 1 giây.'}
          </Text>
          <Processes
            title="RAM nhiều nhất"
            measure="RAM"
            list={server.topMem}
            value={(process) => bytes(process.rssBytes)}
          />
        </>
      ) : null}
    </Stack>
  )
}
