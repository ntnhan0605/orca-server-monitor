// `orca plugin check` draws the panel once per scenario. Every scenario stubs the worker's answer
// from fixtures, so a check never connects to a server. The demo ones make the pictures in media/.
import { defineCheck } from 'orca/testing'
import { collect, type Run } from './collect.ts'
import { DEMO_TARGET, demoFiles, demoRun } from './demo.ts'
import * as fx from './fixtures.ts'
import { listHosts, type ConfigFiles } from './hosts.ts'

const scenario = (run: Run, files: ConfigFiles, base: string, target: string, language = 'en') => ({
  settings: { language },
  requests: {
    'monitor.refresh': () => collect(target, { run }),
    'monitor.hosts': async () => ({
      base,
      selected: target,
      hosts: await listHosts(run, base, null, files)
    })
  }
})
const answer = (overrides?: Parameters<typeof fx.fakeRun>[0], target = fx.TARGET) =>
  scenario(fx.fakeRun(overrides), fx.files, fx.TARGET, target)
const demo = (trouble: boolean, target = DEMO_TARGET, language = 'en') =>
  scenario(demoRun(trouble), demoFiles, '', target, language)
const partial = fx.PROBE_OUTPUT.replace('@@end ss 0', '@@end ss 124')
  .replace('@@end docker 0', '@@end docker 1')
  .replace('@@end mem 0', '@@end mem 1')

export default defineCheck({
  demo: demo(false),
  demoTrouble: demo(true),
  demoGuide: demo(false, ''),
  demoVietnamese: demo(true, DEMO_TARGET, 'vi'),
  full: answer(),
  fullDark: { ...answer(), theme: 'dark' },
  unreachable: answer({ probe: fx.bad(255, 'connect to host x port 22: Operation timed out') }),
  partial: answer({ probe: fx.ok(partial) }),
  macWithoutDocker: answer({ probe: fx.ok(fx.MAC_OUTPUT) }, 'mac'),
  noTunnels: answer({ lsof: fx.bad(1) }),
  invalidTarget: answer({}, '-oProxyCommand=x'),
  noServer: answer({}, '')
})
