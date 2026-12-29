import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { collect } from './collect.ts'
import * as fx from './fixtures.ts'
import { createMonitor } from './monitor.ts'
import type { Snapshot } from './protocol.ts'
import { loadingItem, statusItem, type StatusItem } from './summary.ts'
import { en } from './en.ts'
import { vi } from './vi.ts'
import * as main from './worker.ts'

const take = (overrides?: Parameters<typeof fx.fakeRun>[0], target = fx.TARGET) =>
  collect(target, { run: fx.fakeRun(overrides) })
const healthy = {
  probe: fx.ok(
    fx.PROBE_OUTPUT.replace(' (unhealthy)', '').replace('restarting\tRestarting', 'exited\tExited')
  ),
  ps: fx.ok(fx.PS.replace(' -L 127.0.0.1:9000:127.0.0.1:9000', ' -L 127.0.0.1:9000:127.0.0.1:8085'))
}
const down = { probe: fx.bad(255, 'connect to host x port 22: Operation timed out') }
const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

test('text: name, forwarded ports and RAM when all is well', async () => {
  const item = statusItem(vi, 'dev-box', await take(healthy), null)
  assert.equal(item.text, 'dev-box · 4 port · RAM 42%')
  assert.equal(item.tone, 'neutral')
  assert.match(item.tooltip, /^Cập nhật lúc \d\d:\d\d:\d\d\.$/)
})

test('text: dead forwards and unwell containers stand out', async () => {
  const both = statusItem(vi, 'dev-box', await take(), null)
  assert.equal(both.text, 'dev-box · 3 port · RAM 42% · 3 lỗi')
  assert.equal(both.tone, 'danger')
  assert.match(both.tooltip, /Port hỏng: 9000\. Container lỗi: hub-1, job-1\./)
  const dead = statusItem(vi, 'dev-box', await take({ probe: healthy.probe }), null)
  assert.equal(dead.text, 'dev-box · 3 port · RAM 42% · 1 port hỏng')
  const unwell = statusItem(vi, 'dev-box', await take({ ps: healthy.ps }), null)
  assert.equal(unwell.text, 'dev-box · 4 port · RAM 42% · 2 container lỗi')
})

test('text: an unreachable server shows no numbers, only when it last answered', async () => {
  const item = statusItem(vi, 'dev-box', await take(down), 1000)
  assert.equal(item.text, 'dev-box · mất kết nối')
  assert.equal(item.tone, 'danger')
  assert.match(item.tooltip, /Hết thời gian chờ.*Thử lúc.*Đọc được lần cuối lúc/)
  const auth = await take({ probe: fx.bad(255, 'Permission denied (publickey).') })
  assert.equal(statusItem(vi, 'dev-box', auth, null).text, 'dev-box · lỗi khoá SSH')
})

test('text: what could not be read is not counted as zero', async () => {
  const output = fx.PROBE_OUTPUT.replace('@@end ss 0', '@@end ss 124').replace('@@end mem 0', '@@end mem')
  const item = statusItem(vi, 'dev-box', await take({ ...healthy, probe: fx.ok(output) }), null)
  assert.match(item.text, /^dev-box · \? port · /)
  assert.equal(/RAM/.test(item.text), false)
  assert.match(item.tooltip, /Không đọc được: cổng trên máy chủ/)
  const partial = healthy.probe.stdout.replace('@@end ss 0', '@@end ss 124')
  assert.equal(statusItem(vi, 'x', await take({ probe: fx.ok(partial) }), null).tone, 'warning')
})

test('text and tooltip stay within what Orca accepts', async () => {
  const snapshot = await take()
  const many = Array.from({ length: 80 }, (_, i) => ({ ...snapshot.server!.containers![2]!, name: `hub-${i}` }))
  const item = statusItem(
    vi,
    'a-very-long-server-name.example.com',
    { ...snapshot, server: { ...snapshot.server!, containers: many } },
    null
  )
  assert.ok(item.text.length <= 64 && item.tooltip.length <= 256)
  assert.match(item.text, /RAM 42% · 81 lỗi$/)
})

/** A monitor on a hand-driven clock whose runs end when the test says so. */
function setup() {
  let time = 1_000_000
  const items: StatusItem[] = []
  const runs: { target: string; takeOver: boolean; end(snapshot: Snapshot): void }[] = []
  const monitor = createMonitor({
    now: () => time,
    refresh: (target, takeOver) =>
      new Promise((resolve) => runs.push({ target, takeOver, end: resolve })),
    label: async (target) => target,
    update: (item) => void items.push(item),
    log: () => {},
    text: () => vi
  })
  const make = async (target: string, overrides?: Parameters<typeof fx.fakeRun>[0]) => ({
    ...(await take(overrides)),
    target,
    at: time
  })
  const pass = (ms: number) => {
    time += ms
    monitor.check()
  }
  return { monitor, items, runs, make, pass, text: () => items.at(-1)?.text }
}

test('switching takes the old numbers down at once and drops a late result', async () => {
  const { monitor, runs, make, text } = setup()
  monitor.follow('a')
  runs[0]!.end(await make('a', healthy))
  await flush()
  assert.equal(text(), 'a · 4 port · RAM 42%')
  const late = await make('a', healthy)
  monitor.follow('b')
  assert.equal(text(), 'b · đang đọc…')
  assert.deepEqual([runs[1]!.target, runs[1]!.takeOver], ['b', true])
  monitor.accept(late)
  assert.equal(text(), 'b · đang đọc…')
  runs[1]!.end(await make('b', healthy))
  await flush()
  assert.equal(text(), 'b · 4 port · RAM 42%')
  monitor.follow('')
  assert.equal(text(), 'Chưa chọn máy chủ')
})

test('refreshes every minute, one run at a time, and leaves it to an open panel', async () => {
  const { monitor, runs, make, pass } = setup()
  monitor.follow('a')
  pass(200_000)
  assert.equal(runs.length, 1) // Still running.
  runs[0]!.end(await make('a', healthy))
  await flush()
  pass(55_000)
  assert.equal(runs.length, 1)
  monitor.accept(await make('a', healthy)) // The panel's own refresh.
  pass(55_000)
  assert.equal(runs.length, 1)
  pass(5_000)
  assert.equal(runs.length, 2)
})

test('backs off while unreachable and recovers', async () => {
  const { monitor, runs, make, pass } = setup()
  monitor.follow('a')
  const waits: number[] = []
  for (let i = 0; i < 6; i++) {
    runs.at(-1)!.end(await make('a', down))
    await flush()
    let waited = 0
    for (const before = runs.length; runs.length === before; waited += 60_000) pass(60_000)
    waits.push(waited / 60_000)
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 8, 8])
  runs.at(-1)!.end(await make('a', healthy))
  await flush()
  const before = runs.length
  pass(60_000)
  assert.equal(runs.length, before + 1)
})

test('overdue numbers are taken down, for example after sleep', async () => {
  const { monitor, runs, make, pass, text } = setup()
  monitor.follow('a')
  runs[0]!.end(await make('a', healthy))
  await flush()
  pass(3_600_000)
  assert.equal(text(), loadingItem(vi, 'a').text)
  assert.equal(runs.length, 2)
})

test('the worker shows its item on start and follows a switch in the panel', async () => {
  const host = mockHost({ settings: { target: '', language: 'vi' } })
  const worker = await mountWorker(main, { host })
  await flush()
  const texts = () =>
    host.callsOf('statusBar.update').map((params) => (params as { text: string }).text)
  assert.deepEqual(texts(), ['Chưa chọn máy chủ'])
  // An unsafe target runs nothing, so this stays off the network.
  await worker.request('monitor.refresh', { target: '-x', switched: true })
  await flush()
  assert.equal(texts()[1], '-x · đang đọc…')
  assert.equal(texts().at(-1), '-x · sai địa chỉ')
  // Asking about another server without switching leaves the item alone.
  const before = texts().length
  await worker.request('monitor.refresh', { target: '-y' })
  assert.equal(texts().length, before)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('the panel and the background share one collector', async () => {
  let active = 0
  let most = 0
  const refresh = main.createRefresher(async (target) => {
    most = Math.max(most, ++active)
    await flush()
    active--
    return { ...(await take(healthy)), target }
  })
  const monitor = createMonitor({
    refresh: (target, takeOver) => refresh(target, undefined, takeOver),
    label: async (target) => target,
    update: () => {},
    log: () => {},
    text: () => vi
  })
  monitor.follow('a')
  const panel = refresh('a')
  monitor.follow('b')
  const switched = refresh('b', undefined, true)
  await assert.rejects(panel)
  assert.equal((await switched).target, 'b')
  assert.equal(most, 1)
})

test('text in English', async () => {
  const item = statusItem(en, 'dev-server', await take(), null)
  assert.equal(item.text, 'dev-server · 3 ports · RAM 42% · 3 problems')
  assert.match(item.tooltip, /^Updated at .*Dead ports: 9000\. Containers with problems: hub-1, job-1\.$/)
  assert.equal(statusItem(en, 'dev-server', await take(down), null).text, 'dev-server · offline')
  const longest = statusItem(
    en,
    'a-very-long-server-name.example.com',
    await take({ ps: healthy.ps }),
    null
  )
  assert.match(longest.text, /· 2 container issues$/)
})

test('the status bar starts in English and follows the language a panel reports', async () => {
  const host = mockHost({ settings: { target: '' } })
  const worker = await mountWorker(main, { host })
  await flush()
  const last = () => (host.callsOf('statusBar.update').at(-1) as { text: string }).text
  assert.equal(last(), 'No server chosen')
  await worker.request('monitor.refresh', { target: '-x', locale: 'vi-VN' })
  await flush()
  assert.equal(last(), 'Chưa chọn máy chủ')
  // Kept, so the next start is right before a panel opens.
  assert.equal(host.data().settings.locale, 'vi-VN')
  await worker.deactivate()
})
