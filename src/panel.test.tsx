import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { collect } from './collect.ts'
import * as fx from './fixtures.ts'
import { bytes, dockerStatus, duration, longDuration } from './format.ts'
import { listHosts } from './hosts.ts'
import * as panelModule from './panel'
import type { Snapshot } from './protocol.ts'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const unreachable = { probe: fx.bad(255, 'connect to host x port 22: Operation timed out') }
const take = (overrides?: Parameters<typeof fx.fakeRun>[0]) =>
  collect(fx.TARGET, { run: fx.fakeRun(overrides) })

type Refresh = (input: { target?: string }) => Promise<Snapshot>

async function open(refresh: Refresh, visible = true, selected = fx.TARGET): Promise<TestPanel> {
  const host = mockHost({
    requests: {
      'monitor.refresh': refresh,
      'monitor.hosts': async () => ({
        base: fx.TARGET,
        selected,
        hosts: await listHosts(fx.fakeRun(), fx.TARGET, null, fx.files)
      })
    }
  })
  panel = await mount(panelModule, { host, visible })
  return panel
}
const picker = { label: 'Máy chủ' }
const clean = (view: TestPanel) => {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
}

test('shows forwards with links, dead ones, containers and processes', async () => {
  const view = await open(() => take())
  assert.ok(view.find({ text: '8085 → 8085' }))
  assert.ok(view.find({ text: 'không có gì chạy ở đầu kia' }))
  assert.ok(view.find({ text: 'không khoẻ' }))
  assert.ok(view.find({ text: 'khởi động lại' }))
  assert.ok(view.find({ text: '2 có vấn đề' }))
  assert.deepEqual(view.rowsOf({ label: 'CPU nhiều nhất' }).slice(0, 2), ['700', '710'])
  assert.ok(JSON.stringify(view.tree()).includes('http://localhost:18093'))
  clean(view)
})

test('keeps the last server data with a notice when the server drops', async () => {
  let down = false
  const view = await open(() => take(down ? unreachable : undefined))
  down = true
  await view.press({ label: 'Làm mới' })
  assert.ok(view.find({ text: /Hết thời gian chờ/ }))
  assert.ok(view.find({ text: /dữ liệu cũ lúc/ }))
  assert.ok(view.find({ text: 'hub-1' }))
  assert.equal(view.find({ text: 'không có gì chạy ở đầu kia' }), null)
  assert.ok(view.find({ text: 'chưa kiểm tra được đầu kia' }))
  clean(view)
})

test('an unreachable server on first load shows no old data', async () => {
  const view = await open(() => take(unreachable))
  assert.ok(view.find({ text: /Hết thời gian chờ/ }))
  assert.equal(view.find({ text: /dữ liệu cũ/ }), null)
  assert.equal(view.find({ text: 'Docker' }), null)
  clean(view)
})

test('refreshes only while visible, and never twice at once', async () => {
  let calls = 0
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const view = await open(async () => {
    calls++
    await gate
    return take()
  }, false)
  assert.equal(calls, 0)
  await view.setVisible(true)
  await new Promise((resolve) => setTimeout(resolve, 2300))
  assert.equal(calls, 1)
  release()
  await new Promise((resolve) => setTimeout(resolve, 50))
  await view.setVisible(false)
  clean(view)
})

test('says so when the worker does not answer', async () => {
  const view = await open(async () => {
    throw hostError('unavailable')
  })
  assert.ok(view.find({ text: /Plugin không trả lời/ }))
})

test('Vietnamese text for sizes, ages and docker states', () => {
  assert.equal(longDuration(1115602), '12 ngày 21 giờ')
  assert.equal(longDuration(3605), '1 giờ')
  assert.equal(duration(59.9), '59 giây')
  assert.equal(bytes(16090189824), '15,0 GB')
  assert.equal(dockerStatus('running', 'Up 26 minutes (unhealthy)'), 'Chạy 26 phút')
  assert.equal(dockerStatus('running', 'Up About an hour'), 'Chạy khoảng 1 giờ')
  assert.equal(dockerStatus('exited', 'Exited (137) 3 hours ago'), 'Đã dừng (mã 137), 3 giờ trước')
  assert.equal(dockerStatus('created', 'Created'), 'Chưa chạy')
})

/** Every node of the drawn tree, whatever its shape. */
function nodes(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(nodes)
  if (value === null || typeof value !== 'object') return []
  return [value as Record<string, unknown>, ...Object.values(value).flatMap(nodes)]
}

test('the "not forwarded" count equals the rows shown, none hidden by scrolling', async () => {
  const many = Array.from({ length: 13 }, (_, i) => `LISTEN 0 1 127.0.0.1:${20000 + i} 0.0.0.0:*`)
  const output = fx.PROBE_OUTPUT.replace(fx.SS, many.join('\n'))
  const view = await open(() => take({ probe: fx.ok(output) }))
  assert.equal(view.rowsOf({ label: 'Cổng chưa forward' }).length, 13)
  const drawn = nodes(view.tree())
  assert.ok(drawn.some((node) => node.title === 'Chưa forward (13)'))
  // "md" drew 11 of the 13 rows and no scrollbar.
  assert.equal(drawn.find((node) => node.label === 'Cổng chưa forward')?.maxHeight, 'none')
  clean(view)
})

test('switching clears the old server at once and drops its late answer', async () => {
  const asked: (string | undefined)[] = []
  const late: (() => void)[] = []
  let slow = false
  const view = await open(async ({ target }) => {
    asked.push(target)
    const probe = target === 'mac' ? { probe: fx.ok(fx.MAC_OUTPUT) } : {}
    const snapshot = await collect(target!, { run: fx.fakeRun(probe) })
    if (slow) await new Promise<void>((resolve) => late.push(resolve))
    return snapshot
  })
  assert.ok(view.find({ text: 'hub-1' }))
  slow = true
  // A refresh of the first server is under way when the person picks another one.
  void view.press({ label: 'Làm mới' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  void view.select(picker, 'mac')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(asked, [fx.TARGET, fx.TARGET, 'mac'])
  assert.equal(view.find({ text: 'hub-1' }), null)
  assert.equal(view.find({ text: '8085 → 8085' }), null)
  assert.ok(view.find({ text: 'Đang kết nối…' }))

  late[0]!()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(view.find({ text: 'hub-1' }), null)
  assert.ok(view.find({ text: 'Đang kết nối…' }))

  late[1]!()
  await new Promise((resolve) => setTimeout(resolve, 20))
  await view.settled()
  assert.ok(view.find({ text: '7000 → 8093' }))
  assert.ok(view.find({ text: 'Máy chủ này không có lệnh docker.' }))
  assert.equal(view.find({ text: '8085 → 8085' }), null)
  assert.equal(view.valueOf(picker), 'mac')
  assert.deepEqual(view.host.data().settings.selected, { target: 'mac', base: fx.TARGET })
  clean(view)
})

test('opens on the saved server', async () => {
  const asked: (string | undefined)[] = []
  const view = await open(
    (input) => {
      asked.push(input.target)
      return take()
    },
    true,
    'mac'
  )
  assert.deepEqual(asked, ['mac'])
  assert.equal(view.valueOf(picker), 'mac')
})

test('typing another server validates it before asking for it', async () => {
  const asked: (string | undefined)[] = []
  const view = await open(({ target }) => {
    asked.push(target)
    return collect(target!, { run: fx.fakeRun() })
  })
  const field = { label: 'Địa chỉ máy khác' }
  await view.select(picker, ' other')
  await view.type(field, '-oProxyCommand=x', { submit: true })
  assert.ok(view.find({ label: 'Địa chỉ máy khác' }))
  assert.deepEqual(asked, [fx.TARGET])
  await view.type(field, ' root@10.0.0.1 ', { replace: true, submit: true })
  assert.deepEqual(asked, [fx.TARGET, 'root@10.0.0.1'])
  assert.equal(view.find(field), null)
  assert.equal(view.valueOf(picker), 'root@10.0.0.1')
  clean(view)
})

test('with no server chosen it contacts none and asks for one', async () => {
  const asked: (string | undefined)[] = []
  const view = await open(
    ({ target }) => {
      asked.push(target)
      return take()
    },
    true,
    ''
  )
  assert.ok(view.find({ type: 'EmptyState' }))
  await view.press({ label: 'Làm mới' })
  assert.deepEqual(asked, [])
  await view.select(picker, 'mac')
  assert.deepEqual(asked, ['mac'])
  assert.equal(view.find({ type: 'EmptyState' }), null)
  clean(view)
})

test('explains how to add a server when none is chosen and beside the typing field', async () => {
  const view = await open(() => take(), true, '')
  const guide = () => JSON.stringify(view.tree()).includes('Cách thêm máy chủ')
  assert.ok(guide())
  assert.ok(view.find({ text: 'ssh-copy-id may-dev' }))
  await view.select(picker, 'mac')
  assert.equal(guide(), false)
  await view.select(picker, ' other')
  assert.ok(guide())
  clean(view)
})
