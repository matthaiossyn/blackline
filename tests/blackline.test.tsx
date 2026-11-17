import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Deploy, Mission } from '../types'
import { NO_TALLY, channelOf, countsFor, tallyWith } from '../hooks/channel'
import {
  RUNNING_CAP,
  deployLogOf,
  drawnDeployOf,
  expectedMsOf,
  historyWith,
  isDeployCommand,
  isDrawnBehind,
  isLost,
  logTargetsOf,
  outputPathOf,
  parseNotifications,
  planMsOf,
  planOf,
  progressOf,
  stageRunOf,
  stageRunsOf,
  stageRunsWith,
  stageSpansOf,
  stagesWith,
} from '../hooks/deploy'
import type { DeployLog } from '../hooks/deploy'
import { SEAT_INSET_FROM, backdropOf, hudOf } from '../hooks/hud'
import type { HudView } from '../hooks/hud'
import { MOTION, phase, stretchOf, traceOf } from '../hooks/linework'
import { LOOK, UNPAINTED } from '../hooks/look'
import { applyAdvance, applyFinish, applyMarks, applyReport, applySteps, durationText, etaOf, paceOf, reportOf, stepInputsOf } from '../hooks/mission'
import { companionMissionOf, jobEndOf, jobLinesOf, missionWith } from '../hooks/neighbours'
import { FIELD, retraceMsOf, retraceWaitOf, sceneOf } from '../hooks/scene'
import { grownAt, tickWorthOf } from '../hooks/scene-relay'
import { NO_USAGE, companionPortOf, drawnOf, resetTextOf, usageWith, windowsFromCompanion, windowsFromEngine } from '../hooks/usage'
import type { UsageWindow } from '../types'
import type { SceneView } from '../hooks/scene'

const MINUTE = 60_000
const T0 = 1_000_000
const ID = 'sess-1'

const list = (...rows: [string, 'pending' | 'active' | 'done'][]) => rows.map(([title, status]) => ({ title, status }))
const count = (text: string, part: string) => text.split(part).length - 1

/** A deploy's log as the workshop script writes it: its phases, the builder's steps, and the output between them. */
const DEPLOY_LOG = [
  '> app@1.0.0 deploy:fast',
  'Skipping Azure CLI login check.',
  '[+6s] Deploying example-app with Docker-built fast artifact...',
  '[+6s] Building mcp-server tool registry (dist) before staging...',
  '[+8s] Staging source into D:\\work\\.deploy-cache\\fast-docker\\src...',
  '\t  *EXTRA File \t\t    8675\tD:\\work\\.deploy-cache\\fast-docker\\src\\build.sh',
  '[+15s] Linux dependency cache key: a1b2c3d4e5f6; starting the builder.',
  'Builder runtime: v22.22.3 npm 10.9.8',
  '[build +0s] Syncing source into the build volume...',
  '[build +21s] Installing Linux dependencies with npm ci...',
  'npm warn deprecated inflight@1.0.6: This module is not supported.',
  '[build +58s] Building Next.js standalone bundle...',
  '├ ƒ /api/items/[id]',
  '[build +237s] Assembling standalone artifact...',
  '[build +238s] Checking standalone script dependencies...',
  '[build +249s] Docker-built standalone artifact is ready.',
  '[+282s] Fast artifact ZIP: 89,963,822 bytes (85.8 MiB), BUILD_ID=x7Fq2LmN9pRtV4wYb8KcZ.',
  '[+282s] Starting deployment...',
  'WARNING: Deployment has completed successfully',
  '[+358s] Deployment 6f1c2a7e-3b9d-4c58-a0e4-91d7b2c3f845 completed (Kudu received 2026-11-16T11:26:38Z, finished 2026-11-16T11:27:31Z).',
  'Smoke check waiting (0s): build id: (404) Not Found.',
  '[+398s] Smoke checks passed 40s after the deployment completed; runtime is serving BUILD_ID=x7Fq2LmN9pRtV4wYb8KcZ.',
  '[+398s] Fast deploy complete for example-app.',
]

/** A deploy on a dependency cache hit: it skips npm ci. */
const CACHED_LOG = [
  '[+5s] Deploying example-app with Docker-built fast artifact...',
  '[+5s] Building mcp-server tool registry (dist) before staging...',
  '[+7s] Staging source into D:\\work\\.deploy-cache\\fast-docker\\src...',
  '[+12s] Linux dependency cache key: 0f9e8d7c6b5a; starting the builder.',
  '[build +0s] Syncing source into the build volume...',
  '[build +6s] Linux node_modules cache matches dependency key 0f9e8d7c6b5adf00; skipping npm ci.',
  '[build +6s] Building Next.js standalone bundle...',
  '[build +120s] Assembling standalone artifact...',
  '[build +131s] Docker-built standalone artifact is ready.',
  '[+160s] Fast artifact ZIP: 89,796,253 bytes (85.6 MiB), BUILD_ID=c4chedBuild.',
  '[+160s] Starting deployment...',
  '[+230s] Deployment 0b1c2d3e completed (Kudu received 2026-11-15T09:00:00Z, finished 2026-11-15T09:01:10Z).',
  '[+266s] Smoke checks passed 36s after the deployment completed; runtime is serving BUILD_ID=c4chedBuild.',
  '[+266s] Fast deploy complete for example-app.',
]

/** A build-only run: it builds and zips the artifact and uploads nothing. */
const BUILD_ONLY_LOG = [
  '[+0s] Building mcp-server tool registry (dist) before staging...',
  '[+2s] Staging source into D:\\work\\.deploy-cache\\fast-docker\\src...',
  '[+3s] Linux dependency cache key: 0f9e8d7c6b5a; starting the builder.',
  '[build +0s] Syncing source into the build volume...',
  '[build +6s] Linux node_modules cache matches dependency key 0f9e8d7c6b5adf00; skipping npm ci.',
  '[build +6s] Building Next.js standalone bundle...',
  '[build +120s] Assembling standalone artifact...',
  '[build +131s] Docker-built standalone artifact is ready.',
  '[+136s] Fast artifact ZIP: 89,796,253 bytes (85.6 MiB), BUILD_ID=h3JsD6gPk1QaW9eTn5UyR.',
  '[+136s] Build-only artifact ready: D:\\work\\.deploy-cache\\fast-docker\\out\\deploy_fast.zip (BUILD_ID=h3JsD6gPk1QaW9eTn5UyR).',
]

/** A log as far as the first line holding `line`, with the line ends PowerShell writes. */
const logUpTo = (lines: readonly string[], line: string) => lines.slice(0, lines.findIndex(one => one.includes(line)) + 1).join('\r\n')

function readLog(text: string): DeployLog {
  const log = deployLogOf(text)

  if (log === null) {
    throw new Error('no stamped lines in the fixture')
  }

  return log
}

/** A deploy started at `startedAt` with its stages timed as the measured one was, followed as far as `log` goes. */
function followedDeploy(startedAt: number, log: string | null, now: number): Deploy {
  const plan = planOf([], 398_000)
  const begun: Deploy = {
    taskId: null,
    startedAt,
    expectedMs: planMsOf(plan),
    status: 'running',
    endedAt: null,
    stages: plan.map((stage, index) => (index === 0 ? { ...stage, startedAt } : stage)),
    logs: ['D:/work/deploy.log'],
  }

  return log === null ? begun : { ...begun, stages: stagesWith(begun.stages, readLog(log), startedAt, now) }
}

/** How often a lit lane's name is drawn: once for an animated backdrop and once for a still. At rest a lane has no name. */
const LIT = 2

/** How often the relay draws its lines again in these tests, and the start of the cycle `T0` falls in, ten seconds before it. */
const RETRACE = 45_000
const CYCLE = T0 - 10_000

/** `marks` as a still shows them: every group kept for an animated backdrop taken out, with whatever it holds. */
function withoutLive(marks: string): string {
  let kept = ''
  let from = 0
  let depth = 0
  let liveDepth: number | null = null

  for (const tag of marks.matchAll(/<g\b[^>]*>|<\/g>/g)) {
    const at = tag.index ?? 0

    if (tag[0] === '</g>') {
      if (liveDepth === depth) {
        from = at + tag[0].length
        liveDepth = null
      }

      depth -= 1
    } else {
      depth += 1

      if (liveDepth === null && tag[0] === '<g class="m-live">') {
        kept += marks.slice(from, at)
        liveDepth = depth
      }
    }
  }

  return kept + marks.slice(from)
}

describe('the mission follows the task list', () => {
  test('a step keeps its times when the list is sent again', () => {
    const first = applySteps(null, ID, list(['Read', 'active'], ['Write', 'pending']), T0)
    const second = applySteps(first, ID, list(['read ', 'done'], ['Write', 'active']), T0 + 2 * MINUTE)

    expect(second.startedAt).toBe(T0)
    expect(second.steps[0]).toEqual({ title: 'read ', status: 'done', startedAt: T0, doneAt: T0 + 2 * MINUTE })
    expect(second.steps[1]?.startedAt).toBe(T0 + 2 * MINUTE)
    expect(second.finishedAt).toBeNull()
  })

  test('a list that shares no title with the last one starts a fresh mission', () => {
    const first = applyReport(applySteps(null, ID, list(['Read', 'done'], ['Write', 'active']), T0), ID, { goal: 'Old', now: 'x', etaMinutes: 5, finished: false }, T0)
    const second = applySteps(first, ID, list(['Deploy', 'active']), T0 + 9 * MINUTE)

    expect(second.startedAt).toBe(T0 + 9 * MINUTE)
    expect(second.goal).toBe('')
    expect(second.etaAt).toBeNull()
  })

  test('a list that arrives after its goal keeps the goal', () => {
    const reported = applyReport(null, ID, { goal: 'Ship it', now: 'planning', etaMinutes: 10, finished: false }, T0)
    const planned = applySteps(reported, ID, list(['Plan', 'active'], ['Build', 'pending']), T0 + 1_000)

    expect(planned.goal).toBe('Ship it')
    expect(planned.etaAt).toBe(T0 + 10 * MINUTE)
  })

  test('advance finishes the active step and starts the next; the last advance finishes the mission', () => {
    const started = applySteps(null, ID, list(['A', 'active'], ['B', 'pending']), T0)
    const moved = applyAdvance(started, ID, T0 + MINUTE)
    const ended = applyAdvance(moved, ID, T0 + 3 * MINUTE)

    expect(moved?.steps.map(step => step.status)).toEqual(['done', 'active'])
    expect(ended?.steps.map(step => step.status)).toEqual(['done', 'done'])
    expect(ended?.finishedAt).toBe(T0 + 3 * MINUTE)
    expect(applyAdvance(null, ID, T0)).toBeNull()
    expect(applyAdvance(started, 'another-session', T0)).toBeNull()
  })

  test('marks name steps by their 1-based place', () => {
    const started = applySteps(null, ID, list(['A', 'active'], ['B', 'pending'], ['C', 'pending']), T0)
    const marked = applyMarks(started, ID, [1, 2], 3, T0 + MINUTE)

    expect(marked?.steps.map(step => step.status)).toEqual(['done', 'done', 'active'])
  })

  test('the wrap-up checks every step off, and a new open list after it is new work', () => {
    const started = applySteps(null, ID, list(['A', 'done'], ['B', 'active']), T0)
    const wrapped = applyFinish(started, ID, T0 + MINUTE)
    const reopened = applySteps(wrapped, ID, list(['A', 'done'], ['B', 'done'], ['C', 'active']), T0 + 5 * MINUTE)

    expect(wrapped?.finishedAt).toBe(T0 + MINUTE)
    expect(wrapped?.etaAt).toBeNull()
    expect(reopened.startedAt).toBe(T0 + 5 * MINUTE)
  })

  test('a task list is read as the tools send it, bad rows dropped', () => {
    expect(stepInputsOf([{ content: ' Read  the docs ', status: 'in_progress' }, { content: '', status: 'pending' }, { content: 'X', status: 'nope' }, null])).toEqual([
      { title: 'Read the docs', status: 'active' },
    ])
    expect(stepInputsOf(undefined)).toBeNull()
  })

  test('a report is checked, and finished closes every step', () => {
    expect(reportOf({ goal: 'G' })).toEqual({ error: 'report_progress needs `goal` and `now`, each a non-empty line.' })
    expect('error' in reportOf({ goal: 'G', now: 'n', eta_minutes: -1 })).toBe(true)

    const started = applySteps(null, ID, list(['A', 'done'], ['B', 'active']), T0)
    const finished = applyReport(started, ID, { goal: 'G', now: 'done', etaMinutes: null, finished: true }, T0 + MINUTE)

    expect(finished.steps.every(step => step.status === 'done')).toBe(true)
    expect(finished.finishedAt).toBe(T0 + MINUTE)
  })
})

describe('the ETA', () => {
  const paced = (): Mission => {
    const a = applySteps(null, ID, list(['A', 'active'], ['B', 'pending'], ['C', 'pending']), T0)

    return applyAdvance(a, ID, T0 + 2 * MINUTE) as Mission
  }

  test('with no step finished and none stated there is none', () => {
    expect(etaOf(applySteps(null, ID, list(['A', 'active']), T0))).toBeNull()
  })

  test('the pace figure is anchored at the last step change, so a redraw does not move it', () => {
    const mission = paced()

    // One step took 2 minutes; an active and a pending one remain.
    expect(etaOf(mission)).toEqual({ at: T0 + 2 * MINUTE + 4 * MINUTE, kind: 'pace' })
    expect(paceOf(mission, T0 + 3 * MINUTE).paceMs).toBe(3 * MINUTE)
  })

  test('a stated ETA comes before the pace, and a finished mission has none', () => {
    const stated = applyReport(paced(), ID, { goal: 'G', now: 'n', etaMinutes: 9, finished: false }, T0 + 2 * MINUTE)

    expect(etaOf(stated)).toEqual({ at: T0 + 11 * MINUTE, kind: 'stated' })
    expect(etaOf(applyFinish(stated, ID, T0 + 3 * MINUTE) as Mission)).toBeNull()
  })

  test('durations read as a row shows them', () => {
    expect([durationText(42_000), durationText(14 * MINUTE), durationText(65 * MINUTE), durationText(-5)]).toEqual(['42s', '14m', '1h05m', '0s'])
  })
})

describe('a workshop deploy', () => {
  test('is the script run, not the script named', () => {
    const runs = [
      'powershell -File .\\scripts\\deploy.ps1 -SkipLoginCheck',
      'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_fast.ps1 -SkipLoginCheck',
      '.\\scripts\\deploy_fast.ps1 -SkipLoginCheck',
      'cd D:\\workshop; & .\\scripts\\deploy_fast.previous.ps1',
      'npm run deploy:fast',
      'cd /d/workshop && npm run deploy:fast 2>&1 | tee deploy.log',
    ]
    const names = [
      'cat scripts/deploy_fast.ps1',
      'grep -n "Write-Host" scripts/deploy_fast.ps1 | head',
      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'scripts\\\\deploy\\.ps1' }",
      'powershell -File .\\scripts\\deploy_fast.ps1 -BuildOnly',
      'npm run build',
      'git log --oneline -- scripts/deploy.ps1',
    ]

    expect(runs.filter(isDeployCommand)).toEqual(runs)
    expect(names.filter(isDeployCommand)).toEqual([])
  })

  test('is expected to take the median of the timed ones, else the configured time', () => {
    expect(expectedMsOf([], 6.5)).toBe(6.5 * MINUTE)
    expect(expectedMsOf([], Number.NaN)).toBe(6.5 * MINUTE)
    expect(expectedMsOf([6 * MINUTE, 20 * MINUTE, 7 * MINUTE], 6.5)).toBe(7 * MINUTE)
    expect(expectedMsOf([6 * MINUTE, 7 * MINUTE], 6.5)).toBe(6.5 * MINUTE)
    expect(historyWith('garbage', 5)).toEqual([5])
    expect(historyWith([1, 2, 3, 4, 5, 6, 7], 8)).toEqual([2, 3, 4, 5, 6, 7, 8])
  })

  test('timed as a whole, never reads as finished until it is', () => {
    const running: Deploy = { taskId: 'b1', startedAt: T0, expectedMs: 6 * MINUTE, status: 'running', endedAt: null, stages: [], logs: [] }

    expect(progressOf(running, T0 + 3 * MINUTE)).toMatchObject({ fraction: 0.5, remainingMs: 3 * MINUTE, dueAt: T0 + 6 * MINUTE, stage: -1 })
    expect(progressOf(running, T0 + 60 * MINUTE)).toMatchObject({ fraction: RUNNING_CAP, remainingMs: 0, overMs: 54 * MINUTE })
    expect(progressOf({ ...running, status: 'completed', endedAt: T0 + MINUTE }, T0 + MINUTE).fraction).toBe(1)
    expect(stageSpansOf(running, T0 + MINUTE)).toEqual([])
    expect(isLost(running, T0 + 23 * MINUTE)).toBe(false)
    expect(isLost(running, T0 + 25 * MINUTE)).toBe(true)
  })

  test('its log is read for where each stage began, on the deploy’s own clock', () => {
    expect(deployLogOf(DEPLOY_LOG.join('\r\n'))).toEqual({
      // The builder's steps placed by the phase that started the builder, 15 s in.
      startedSec: { prepare: 0, source: 6, builder: 15, deps: 36, next: 73, package: 252, upload: 282, live: 358 },
      skipped: [],
      doneSec: 398,
      buildId: 'x7Fq2LmN9pRtV4wYb8KcZ',
    })
    expect(deployLogOf(logUpTo(DEPLOY_LOG, 'Building Next.js'))).toEqual({
      startedSec: { prepare: 0, source: 6, builder: 15, deps: 36, next: 73 },
      skipped: [],
      doneSec: null,
      buildId: null,
    })
    expect(deployLogOf(CACHED_LOG.join('\n'))).toEqual({
      startedSec: { prepare: 0, source: 5, builder: 12, next: 18, package: 132, upload: 160, live: 230 },
      skipped: ['deps'],
      doneSec: 266,
      buildId: 'c4chedBuild',
    })
    // A build-only run never says it is done: it is no deploy.
    expect(deployLogOf(BUILD_ONLY_LOG.join('\n'))).toMatchObject({ startedSec: { prepare: 0, source: 0, builder: 3, next: 9, package: 123 }, doneSec: null })
    expect(deployLogOf('npm ERR! code ELIFECYCLE\nEXIT=1')).toBeNull()
    expect(deployLogOf('')).toBeNull()
  })

  test('a finished deploy’s log gives each stage’s time, and an unfinished or build-only one none', () => {
    expect(stageRunOf(readLog(DEPLOY_LOG.join('\n')), 5)).toEqual({
      id: 'x7Fq2LmN9pRtV4wYb8KcZ',
      at: 5,
      seconds: { prepare: 6, source: 9, builder: 21, deps: 37, next: 179, package: 30, upload: 76, live: 40 },
    })
    // A skipped stage took no time.
    expect(stageRunOf(readLog(CACHED_LOG.join('\n')), 5)?.seconds).toEqual({ prepare: 5, source: 7, builder: 6, deps: 0, next: 114, package: 28, upload: 70, live: 36 })
    expect(stageRunOf(readLog(logUpTo(DEPLOY_LOG, 'Starting deployment')), 5)).toBeNull()
    expect(stageRunOf(readLog(BUILD_ONLY_LOG.join('\n')), 5)).toBeNull()
  })

  test('each stage is timed by the median of the runs that had it, a stage most runs skip adding little ahead', () => {
    const full = stageRunOf(readLog(DEPLOY_LOG.join('\n')), 1)
    const cached = stageRunOf(readLog(CACHED_LOG.join('\n')), 2)
    const noted = { id: 'n', at: 3, seconds: { deps: 0, next: 120 } }

    if (full === null || cached === null) {
      throw new Error('the fixtures are finished deploys')
    }

    const plan = planOf([full, cached, noted], 6.5 * MINUTE)
    const of = (key: string) => plan.find(stage => stage.key === key)

    expect(of('next')).toMatchObject({ expectedMs: 120_000, aheadMs: 120_000 })
    // npm ci ran once in three: 37 s when it runs, nothing to expect of it ahead.
    expect(of('deps')).toMatchObject({ expectedMs: 37_000, aheadMs: 0 })
    // Timed by the two runs that uploaded.
    expect(of('upload')).toMatchObject({ expectedMs: 73_000, aheadMs: 73_000 })

    // Untimed, the stages share the configured time as the measured deploy did.
    const fresh = planOf([], 398_000)

    expect(fresh.map(stage => stage.expectedMs)).toEqual([6_000, 9_000, 21_000, 37_000, 179_000, 30_000, 76_000, 40_000])
    expect(planMsOf(fresh)).toBe(398_000)
  })

  test('the stage history keeps each build once and the newest twelve, and drops what it cannot read', () => {
    const run = { id: 'a', at: 1, seconds: { next: 100 } }
    const many = Array.from({ length: 13 }, (_, index) => ({ id: `r${index}`, at: index, seconds: { next: 100 + index } }))

    expect(stageRunsWith('garbage', [run])).toEqual([run])
    expect(stageRunsWith([run], [{ ...run, at: 99, seconds: { next: 1 } }])).toEqual([run])
    expect(stageRunsWith([], many).map(one => one.id)).toEqual(many.slice(1).map(one => one.id))
    expect(stageRunsOf([{ id: 'x', at: 1, seconds: { warp: 3 } }, { id: 'y', at: 2, seconds: { next: -1 } }, null, run])).toEqual([run])
  })

  test('followed through its stages, it moves evenly through one that keeps time and slows in one that runs long', () => {
    const building = logUpTo(DEPLOY_LOG, 'Building Next.js')

    // 27 s into a build that usually takes 179 s, with packaging, upload and going live to come.
    expect(progressOf(followedDeploy(T0, building, T0 + 100_000), T0 + 100_000)).toMatchObject({
      remainingMs: 152_000 + 30_000 + 76_000 + 40_000,
      dueAt: T0 + 398_000,
      spanMs: 398_000,
      steadyMs: 152_000,
      stage: 4,
      overMs: 0,
    })
    expect(Math.round(progressOf(followedDeploy(T0, building, T0 + 100_000), T0 + 100_000).fraction * 1e6)).toBe(Math.round((100 / 398) * 1e6))

    // 30 s past its usual time the build is still given a tenth of it, and nothing moves until the log does.
    expect(progressOf(followedDeploy(T0, building, T0 + 282_000), T0 + 282_000)).toMatchObject({
      remainingMs: 17_900 + 146_000,
      overMs: 30_000,
      steadyMs: 0,
    })

    // On a cache hit npm ci is skipped, and its time no longer counts ahead.
    const cacheHit = DEPLOY_LOG.map(line => line.replace('Installing Linux dependencies with npm ci...', 'Linux node_modules cache matches dependency key 2c00; skipping npm ci.'))

    expect(progressOf(followedDeploy(T0, logUpTo(cacheHit, 'skipping npm ci'), T0 + 20_000), T0 + 20_000).remainingMs).toBe(16_000 + 179_000 + 30_000 + 76_000 + 40_000)
    expect(progressOf({ ...followedDeploy(T0, building, T0), status: 'completed', endedAt: T0 + 400_000 }, T0 + 400_000)).toMatchObject({ fraction: 1, remainingMs: 0 })
  })

  test('its stages lie along the bar as long as each took or is expected to take, so the bar fills as far as the time spent', () => {
    const now = T0 + 100_000
    const spans = stageSpansOf(followedDeploy(T0, logUpTo(DEPLOY_LOG, 'Building Next.js'), now), now)

    expect(spans.map(span => span.state)).toEqual(['done', 'done', 'done', 'done', 'running', 'ahead', 'ahead', 'ahead'])
    expect(spans.map(span => span.ms)).toEqual([6_000, 9_000, 21_000, 37_000, 179_000, 30_000, 76_000, 40_000])
    expect(spans[3]?.doneAt).toBe(T0 + 73_000)
    expect(Math.round(spans.reduce((sum, span) => sum + span.ms * span.filled, 0))).toBe(100_000)

    const finished = { ...followedDeploy(T0, DEPLOY_LOG.join('\n'), T0 + 400_000), status: 'completed' as const, endedAt: T0 + 400_000 }

    expect(stageSpansOf(finished, T0 + 400_000).every(span => span.state === 'done')).toBe(true)
    expect(stageSpansOf(finished, T0 + 400_000).at(-1)?.ms).toBe(42_000)
  })

  test('a still’s bar is redrawn once it is a few percent behind, or its due time has moved', () => {
    const timed: Deploy = { taskId: null, startedAt: T0, expectedMs: 400_000, status: 'running', endedAt: null, stages: [], logs: [] }
    const drawn = drawnDeployOf(timed, T0)

    expect(isDrawnBehind(drawn, timed, T0 + 12_000)).toBe(false)
    expect(isDrawnBehind(drawn, timed, T0 + 16_000)).toBe(true)
    expect(isDrawnBehind(null, timed, T0)).toBe(true)
    expect(isDrawnBehind(drawn, { ...timed, startedAt: T0 - 1 }, T0)).toBe(true)

    // A stage running long moves its due time on while the percent barely moves.
    const late = followedDeploy(T0, logUpTo(DEPLOY_LOG, 'Building Next.js'), T0 + 100_000)

    expect(isDrawnBehind(drawnDeployOf(late, T0 + 260_000), late, T0 + 270_000)).toBe(false)
    expect(isDrawnBehind(drawnDeployOf(late, T0 + 260_000), late, T0 + 285_000)).toBe(true)
  })

  test('its log is the file its command sends its output to', () => {
    expect(logTargetsOf('mkdir -p applogs/deploys && npm run deploy:fast > applogs/deploys/deploy.log 2>&1; echo "EXIT=$?"', 'D:\\work')).toEqual([
      'D:/work/applogs/deploys/deploy.log',
    ])
    expect(logTargetsOf('cd /d/workshop && npm run deploy:fast >> logs/deploy.log 2>&1', 'C:/elsewhere')).toEqual(['D:/workshop/logs/deploy.log'])
    expect(logTargetsOf('npm run deploy:fast *> applogs\\deploys\\deploy.log; "EXIT=$LASTEXITCODE"', 'D:\\work')).toEqual(['D:/work/applogs/deploys/deploy.log'])
    expect(logTargetsOf('npm run deploy:fast 2>&1 | Tee-Object -FilePath "D:\\logs\\deploy run.log"', 'D:\\work')).toEqual(['D:/logs/deploy run.log'])
    expect(logTargetsOf('npm run deploy:fast 2>&1 | tee -a ../deploy.log', 'D:/work/app')).toEqual(['D:/work/deploy.log'])
    expect(logTargetsOf('npm run deploy:fast > deploy.log 2>&1', '/home/me/work')).toEqual(['/home/me/work/deploy.log'])

    // No file, or none that can be placed: the null device, a variable, past a `cd` to one, and Git Bash's own mounts.
    expect(logTargetsOf('npm run deploy:fast > /dev/null 2>&1', 'D:/work')).toEqual([])
    expect(logTargetsOf('npm run deploy:fast > "$LOG" 2>&1', 'D:/work')).toEqual([])
    expect(logTargetsOf('cd "$ROOT" && npm run deploy:fast > deploy.log', 'D:/work')).toEqual([])
    expect(logTargetsOf('npm run deploy:fast > /tmp/deploy.log', 'D:/work')).toEqual([])
    expect(logTargetsOf('npm run deploy:fast', 'D:/work')).toEqual([])

    expect(outputPathOf('Command running in background with ID: b9. Output is being written to: C:\\Temp\\claude\\tasks\\b9.output')).toBe('C:\\Temp\\claude\\tasks\\b9.output')
    expect(outputPathOf('in background')).toBeNull()
  })

  test('ends on its own task notification', () => {
    const text = `<task-notification>\n<task-id>b7</task-id>\n<status>completed</status>\n</task-notification> and <task-notification><task-id>b8</task-id><status>killed</status></task-notification>`

    expect(parseNotifications(text)).toEqual([
      { taskId: 'b7', status: 'completed' },
      { taskId: 'b8', status: 'failed' },
    ])
    expect(parseNotifications('nothing here')).toEqual([])
  })
})

describe('what the neighbouring mods hold', () => {
  test('running jobs are listed, without the deploy and without what is not a job', () => {
    const theirs = [
      { id: 'b1', label: 'Deploy', status: 'running', startedAt: T0, etaMs: 7 * MINUTE },
      { id: 'b2', label: 'Build', status: 'running', startedAt: T0, etaMs: null },
      { id: 'b3', label: 'Old', status: 'completed', startedAt: T0, etaMs: null },
      'junk',
    ]

    expect(jobLinesOf(theirs, 'b1')).toEqual([{ id: 'b2', label: 'Build', startedAt: T0, etaMs: null }])
    expect(jobLinesOf(undefined, null)).toEqual([])
    expect([jobEndOf(theirs, 'b3'), jobEndOf(theirs, 'b1'), jobEndOf(theirs, 'zz')]).toEqual(['completed', null, null])
  })

  test("the companion's plan fills in a goal and ETA this mod lacks, for this session alone", () => {
    const plan = { sessionId: ID, goal: 'Ship', now: 'x', steps: [{ title: 'A', status: 'active', startedAt: T0, doneAt: null }], startedAt: T0, etaAt: T0 + MINUTE, finishedAt: null }
    const own = applySteps(null, ID, list(['A', 'active']), T0)
    const theirs = companionMissionOf(plan, ID)

    expect(companionMissionOf(plan, 'other')).toBeNull()
    expect(companionMissionOf('junk', ID)).toBeNull()
    expect(missionWith(own, theirs)).toMatchObject({ goal: 'Ship', etaAt: T0 + MINUTE })
    expect(missionWith(null, theirs)).toEqual(theirs)
    expect(missionWith(own, null)).toEqual(own)
  })
})

describe('the plan’s usage', () => {
  const window = (key: string, label: string, percent: number, at: number, resetsAt: number | null = null): UsageWindow => ({ key, label, percent, resetsAt, at })

  test('the Companion is looked for where it says it listens', () => {
    // Pinned in the environment, then the port it last bound, then its default; a config saved with a byte-order mark too.
    expect(companionPortOf('4600', '{"port":4518}')).toBe(4600)
    expect(companionPortOf(undefined, '{"port":4518}')).toBe(4518)
    expect(companionPortOf(undefined, '﻿{"port":4519}')).toBe(4519)
    expect(companionPortOf('', null)).toBe(4517)
    expect(companionPortOf('nope', '{not json')).toBe(4517)
    expect(companionPortOf(undefined, '{"port":-3}')).toBe(4517)
  })

  test('the engine’s windows are the plan’s, in the words the Companion uses', () => {
    const read = windowsFromEngine(
      [
        { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-11-16T14:00:00Z' },
        { kind: 'seven_day', percentUsed: 12 },
        // A gateway's spend limit is not the plan's.
        { kind: 'spend_limit', percentUsed: 104 },
        { kind: 'five_hour', percentUsed: Number.NaN },
      ],
      T0,
    )

    expect(read).toEqual([
      { key: 'five_hour', label: '5-hour', percent: 23.5, resetsAt: Date.parse('2026-11-16T14:00:00Z'), at: T0 },
      { key: 'seven_day', label: 'Weekly', percent: 12, resetsAt: null, at: T0 },
    ])
  })

  test('a Companion answer is taken only when it is one', () => {
    const answer = {
      ok: true,
      fetchedAt: T0,
      stale: false,
      windows: [
        { key: 'five_hour', label: '5-hour', percent: 22, resetsAt: '2026-11-16T14:00:00Z' },
        { key: 'model:fable', label: 'Fable weekly', percent: 0, resetsAt: null },
        { key: '', label: 'Nameless', percent: 3 },
        { key: 'model:x', label: 'X weekly', percent: 'lots' },
        'junk',
      ],
    }

    expect(windowsFromCompanion(answer)).toEqual([
      { key: 'five_hour', label: '5-hour', percent: 22, resetsAt: Date.parse('2026-11-16T14:00:00Z'), at: T0 },
      { key: 'model:fable', label: 'Fable weekly', percent: 0, resetsAt: null, at: T0 },
    ])
    // An older Companion's 404, one with its bars switched off, and anything else.
    expect(windowsFromCompanion({ ok: false, error: 'not found' })).toBeNull()
    expect(windowsFromCompanion({ ok: true, windows: [], fetchedAt: null })).toBeNull()
    expect(windowsFromCompanion('junk')).toBeNull()
    expect(windowsFromCompanion(null)).toBeNull()
  })

  test('readings meet newest first, and a Companion reading speaks for the whole account', () => {
    const companion = [window('model:fable', 'Fable weekly', 4, T0), window('seven_day', 'Weekly', 12, T0), window('five_hour', '5-hour', 20, T0)]
    const held = usageWith(NO_USAGE, companion, true)

    // Listed as the Companion's panel lists them.
    expect(held.windows.map(one => one.key)).toEqual(['five_hour', 'seven_day', 'model:fable'])

    // The engine's later reading of the 5-hour window wins; its silence about Fable takes nothing away.
    const later = usageWith(held, [window('five_hour', '5-hour', 23, T0 + MINUTE)], false)

    expect(later.windows.map(one => [one.key, one.percent])).toEqual([
      ['five_hour', 23],
      ['seven_day', 12],
      ['model:fable', 4],
    ])

    // A Companion reading older than the engine's leaves that window be, and one without Fable means Fable is gone.
    const after = usageWith(later, [window('five_hour', '5-hour', 21, T0 + 30_000), window('seven_day', 'Weekly', 13, T0 + 30_000)], true)

    expect(after.windows.map(one => [one.key, one.percent])).toEqual([
      ['five_hour', 23],
      ['seven_day', 13],
    ])
  })

  test('a reading that changes nothing the HUD draws is no change', () => {
    const at = (percent: number, readAt: number, resetsAt: number | null = T0 + 3_600_000) => ({ windows: [window('five_hour', '5-hour', percent, readAt, resetsAt)] })

    expect(drawnOf(at(22.4, T0))).toBe(drawnOf(at(21.6, T0 + MINUTE)))
    expect(drawnOf(at(22.4, T0))).toBe(drawnOf(at(22, T0, T0 + 3_600_000 + 10_000)))
    expect(drawnOf(at(22.4, T0))).not.toBe(drawnOf(at(22.6, T0)))
    expect(drawnOf(at(22, T0))).not.toBe(drawnOf(at(22, T0, T0 + 3_700_000)))
    expect(drawnOf(at(22, T0))).not.toBe(drawnOf(NO_USAGE))
  })

  test('a reset is told as a time that stays true: today’s time, a weekday within the week, a date beyond', () => {
    // Monday 16 November 2026, nine in the morning, in the machine's own time.
    const now = new Date(2026, 10, 16, 9, 0).getTime()

    expect(resetTextOf(new Date(2026, 10, 16, 14, 0).getTime(), now)).toBe('14:00')
    expect(resetTextOf(new Date(2026, 10, 17, 0, 30).getTime(), now)).toBe('Tue 00:30')
    expect(resetTextOf(new Date(2026, 10, 20, 10, 4).getTime(), now)).toBe('Fri 10:04')
    expect(resetTextOf(new Date(2026, 10, 30, 9, 0).getTime(), now)).toBe('30/11 09:00')
  })
})

describe('the drawing', () => {
  const view = (over: Partial<HudView>): HudView => ({ now: T0, mode: 'full', turnStartedAt: null, mission: null, deploy: null, jobs: [], usage: [], ...over })
  const mission = applyReport(
    applySteps(null, ID, list(['Read <the> "docs" & notes', 'done'], ['Build', 'active'], ['Ship', 'pending']), T0 - MINUTE),
    ID,
    { goal: 'A goal', now: 'n', etaMinutes: 4, finished: false },
    T0,
  )

  test('off draws nothing, compact leaves the steps out', () => {
    expect(hudOf(view({ mode: 'off', mission }))).toEqual({ style: '', marks: '' })
    expect(hudOf(view({ mode: 'compact', mission })).marks).not.toContain('Build')
    expect(hudOf(view({ mission })).marks).toContain('Build')
  })

  test('titles are escaped', () => {
    const marks = hudOf(view({ mission })).marks

    expect(marks).toContain('Read &lt;the&gt; &quot;docs&quot; &amp; notes')
    expect(marks).not.toContain('<the>')
  })

  test('a countdown starts on the remaining time and stops at zero', () => {
    const { marks } = hudOf(view({ mission }))
    // 4:00 left: the seconds digit shows 0, which is the last place on a strip
    // counting down from 9, and it runs for exactly the time that is left.
    const seconds = /animation-name:h-r10-320;animation-duration:10000ms;animation-delay:-9000ms;animation-iteration-count:([\d.]+)/.exec(marks)

    expect(seconds).not.toBeNull()
    expect(Number(seconds?.[1])).toBe((9_000 + 4 * MINUTE) / 10_000)
    expect(marks).toContain('ETA · 1/3')
    expect(marks).toContain('OVER · 1/3')
  })

  test('each state has its caption', () => {
    expect(hudOf(view({})).marks).toContain('READY')
    expect(hudOf(view({ turnStartedAt: T0 - 5_000 })).marks).toContain('WORKING')
    expect(hudOf(view({ mission: applySteps(null, ID, list(['A', 'active']), T0) })).marks).toContain('ELAPSED · 0/1')
    expect(hudOf(view({ mission: applyFinish(mission, ID, T0 + MINUTE) })).marks).toContain('DONE · 3/3')
  })

  test('a deploy timed as a whole shows its share of the usual time, and its end', () => {
    const running: Deploy = { taskId: null, startedAt: T0 - 3 * MINUTE, expectedMs: 6 * MINUTE, status: 'running', endedAt: null, stages: [], logs: [] }

    expect(hudOf(view({ deploy: running })).marks).toContain('--h-from:0.5')
    expect(hudOf(view({ deploy: { ...running, status: 'completed', endedAt: T0 } })).marks).toContain('done in 3m')
    expect(hudOf(view({ deploy: { ...running, status: 'failed', endedAt: T0 } })).marks).toContain('failed after 3m')
  })

  test('a deploy followed through its stages draws a segment for each and names the one running', () => {
    const followed = followedDeploy(T0 - 100_000, logUpTo(DEPLOY_LOG, 'Building Next.js'), T0)
    const marks = hudOf(view({ deploy: followed })).marks

    expect(marks).toContain('>5/8</text>')
    expect(marks).toContain('>Building Next.js</text>')
    expect(marks).toContain('usual 3m')
    // Four stages done, the build's track under its fill, and three to come.
    expect(count(marks, 'class="h-sealed"')).toBe(4)
    expect(count(marks, 'class="h-dim"')).toBe(4)

    // 78 s past the build's usual time.
    expect(hudOf(view({ deploy: followed, now: T0 + 230_000 })).marks).toContain('>1m over usual</text>')

    expect(hudOf(view({ deploy: { ...followed, status: 'failed', endedAt: T0 } })).marks).toMatch(
      /<g fill="#e5484d"><text x="0" y="[\d.]+" class="h-num">5\/8<\/text><text [^>]*>Building Next\.js<\/text><\/g>/,
    )

    const finished = { ...followedDeploy(T0 - 400_000, DEPLOY_LOG.join('\n'), T0), status: 'completed' as const, endedAt: T0 }
    const done = hudOf(view({ deploy: finished })).marks

    expect(done).toContain('done in 7m')
    expect(done).not.toContain('/8</text>')
    expect(count(done, 'class="h-sealed"')).toBe(8)
  })

  test('where the backdrop is a still, a clock gives way to a time of day that stays true', () => {
    // The countdown and the count of the overrun are for an animated backdrop; a still says when it is due.
    expect(hudOf(view({ mission })).marks).toMatch(/<g class="m-still"><text [^>]*>\d\d:\d\d<\/text><text [^>]*>ETA · 1\/3<\/text><\/g>/)
    expect(hudOf(view({ mission: { ...mission, etaAt: T0 - MINUTE } })).marks).toMatch(
      /<g class="m-still"><text [^>]*fill="#e0a53a">\d\d:\d\d<\/text><text [^>]*>OVER · 1\/3<\/text><\/g>/,
    )
    expect(hudOf(view({ turnStartedAt: T0 - 5_000 })).marks).toMatch(/<g class="m-still"><text [^>]*>\d\d:\d\d<\/text><text [^>]*>WORKING SINCE<\/text><\/g>/)

    const running: Deploy = { taskId: null, startedAt: T0 - 3 * MINUTE, expectedMs: 6 * MINUTE, status: 'running', endedAt: null, stages: [], logs: [] }

    expect(hudOf(view({ deploy: running })).marks).toMatch(/<g class="m-still"><text [^>]*>50% · due \d\d:\d\d<\/text><\/g>/)
    expect(backdropOf(sceneOf('relay', { now: T0, isWorking: false, turnStartedAt: null, turnEndedAt: null, pulse: null, tally: NO_TALLY.counts, stepDoneAt: null, retraceMs: 0 }), hudOf(view({})), FIELD)).toContain(
      '.m-live{visibility:hidden;animation:m-show 1ms linear -1s both}.m-still{animation:m-hide 1ms linear -1s both}',
    )
  })

  test('the plan’s limits are listed under READY, each over its bar, amber from 70% and red from 90%', () => {
    const limit = (key: string, label: string, percent: number): UsageWindow => ({ key, label, percent, resetsAt: T0 + 3 * 3_600_000, at: T0 })
    const marks = hudOf(view({ usage: [limit('five_hour', '5-hour', 22), limit('seven_day', 'Weekly', 74), limit('model:fable', 'Fable weekly', 93)] })).marks
    const fills = [...marks.matchAll(/<rect x="0" y="[\d.]+" width="([\d.]+)" height="2" fill="(#[0-9a-f]{6})"/g)].map(found => [Number(found[1]), found[2]])

    expect(marks).toContain('class="h-cap">READY</text>')
    for (const label of ['5-HOUR', 'WEEKLY', 'FABLE WEEKLY']) {
      expect(marks).toContain(`class="h-cap">${label}</text>`)
    }

    // Each bar filled as far as is used, of the column's 292 pixels, in the colour its figure takes.
    expect(fills).toEqual([
      [64.24, '#f4f4f5'],
      [216.08, '#e0a53a'],
      [271.56, '#e5484d'],
    ])
    expect(marks).toContain('<tspan fill="#e5484d">93%</tspan><tspan fill="#8e8e97"> · resets ')
    // Under READY the column opens, framed, where READY alone has none.
    expect(marks).toContain('class="h-body"')
    expect(hudOf(view({})).marks).not.toContain('h-body')
  })

  test('a window whose reset has passed is drawn as the new window, and the work comes after a rule', () => {
    const passed: UsageWindow = { key: 'five_hour', label: '5-hour', percent: 88, resetsAt: T0 - MINUTE, at: T0 - 2 * 3_600_000 }
    const marks = hudOf(view({ usage: [passed] })).marks

    expect(marks).toContain('<tspan fill="#f4f4f5">0%</tspan></text>')
    expect(marks).not.toContain('resets')
    expect(marks).not.toContain('fill="#e0a53a"')

    const mission = applySteps(null, ID, list(['Read', 'active']), T0)
    const working = hudOf(view({ usage: [passed], mission })).marks

    // The limits first, then a rule, then the steps; compact keeps the clock alone.
    expect(working).toMatch(/5-HOUR[\s\S]*<path d="M0 [\d.]+H292" class="h-line"\/>[\s\S]*Read/)
    expect(hudOf(view({ usage: [passed], mission, mode: 'compact' })).marks).not.toContain('5-HOUR')
  })

  test('the column is seated clear of the rail in a window with room for it, and in the corner otherwise', () => {
    const { style } = hudOf(view({ mission }))

    expect(style).toContain('.h-seat{transform:translate(-320px,84px)}')
    expect(style).toContain(`@media (min-width:${SEAT_INSET_FROM}px){.h-seat{transform:translate(-640px,84px)}}`)
    // Sidebar, rail and conversation, with the column and its clearance in each margin.
    expect(SEAT_INSET_FROM).toBe(224 + 320 + 768 + 2 * (292 + 28 + 20))
  })

  test('the steps are a strip of segments, one each: white once done, ember while it runs, dim until then', () => {
    const { marks } = hudOf(view({ mission }))
    const segments = [...marks.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="2" (fill="#e8845c" class="h-breathe"|class="h-sealed"|class="h-dim")/g)]

    expect(segments.map(found => found[4])).toEqual(['class="h-sealed"', 'fill="#e8845c" class="h-breathe"', 'class="h-dim"'])
    // On whole pixels, three apart, from the column's left edge to its right.
    expect(segments.map(found => [Number(found[1]), Number(found[3])])).toEqual([
      [0, 95],
      [98, 96],
      [197, 95],
    ])
    expect(new Set(segments.map(found => found[2])).size).toBe(1)
    // A step that has just finished arrives lit, as its row does.
    expect(marks).toContain('class="h-sealed" style="animation:h-seal 2600ms ease-out -60000ms both"')
  })

  test('more steps than can be told apart are one bar, filled as far as the steps done', () => {
    // As the companion's plan can hand over: this mod's own list stops at forty steps, which still fit a segment each.
    const crowd: Mission = {
      sessionId: ID,
      goal: '',
      now: '',
      startedAt: T0 - MINUTE,
      etaAt: null,
      finishedAt: null,
      steps: Array.from({ length: 120 }, (_, index) => ({
        title: `Step ${index}`,
        status: index < 30 ? ('done' as const) : index === 30 ? ('active' as const) : ('pending' as const),
        startedAt: null,
        doneAt: null,
      })),
    }
    const { marks } = hudOf(view({ mission: crowd }))
    const forty = hudOf(view({ mission: { ...crowd, steps: crowd.steps.slice(0, 40) } })).marks

    expect(marks).toMatch(/<rect x="0" y="\d+" width="292" height="2" class="h-dim"\/><rect x="0" y="\d+" width="73" height="2" class="h-sealed"\/>/)
    expect(count(marks, 'height="2"')).toBe(2)
    expect(count(forty, 'height="2"')).toBe(40)
  })

  test('a step still to come carries its place in the whole list, and a folded list keeps the count', () => {
    const short = hudOf(view({ mission })).marks

    expect(short).toMatch(/<text [^>]*class="h-num h-breathe" fill="#e8845c"[^>]*>02<\/text>/)
    expect(short).toMatch(/<text [^>]*class="h-num" fill="#8e8e97">03<\/text>/)
    // A finished step is checked off instead.
    expect(short).not.toContain('>01</text>')
    expect(count(short, 'class="h-check"')).toBe(1)

    const rows = Array.from({ length: 12 }, (_, index): [string, 'pending' | 'active' | 'done'] => [`Step ${index + 1}`, index < 5 ? 'done' : index === 5 ? 'active' : 'pending'])
    const folded = hudOf(view({ mission: applySteps(null, ID, list(...rows), T0) })).marks

    expect(folded).toContain('>4 done</text>')
    expect([...folded.matchAll(/class="h-num[^"]*"[^>]*>(\d+)<\/text>/g)].map(found => found[1])).toEqual(['06', '07', '08'])
    expect(folded).toContain('>+4 more</text>')
  })

  test('four corners frame the column and close under its last row; the head alone has a frame of its own', () => {
    const boxes = (marks: string) =>
      [...marks.matchAll(/<path class="h-line h-frame" d="([^"]*)"\/>/g)].map(found => {
        const corners = [...(found[1] ?? '').matchAll(/M(-?[\d.]+) (-?[\d.]+)V(-?[\d.]+)H(-?[\d.]+)/g)]
        const xs = corners.flatMap(corner => [Number(corner[1]), Number(corner[4])])
        const ys = corners.flatMap(corner => [Number(corner[2]), Number(corner[3])])

        return { corners: corners.length, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
      })
    const lowestRow = (marks: string) => Math.max(...[...marks.matchAll(/<text x="[\d.]+" y="([\d.]+)"/g)].map(found => Number(found[1])))

    // Nothing but the head: one frame, and narrower where all it says is READY.
    const [ready] = boxes(hudOf(view({})).marks)
    const [brief] = boxes(hudOf(view({ mode: 'compact', mission })).marks)

    expect(boxes(hudOf(view({})).marks)).toHaveLength(1)
    expect(ready?.corners).toBe(4)
    expect(ready?.right).toBeLessThan(brief?.right ?? 0)
    expect(hudOf(view({ mode: 'compact', mission })).marks).not.toContain('h-brief')

    // With a body: the column's frame goes with the body, and the head's stands by for a window that hides it.
    const full = hudOf(view({ mission }))
    const [standby, whole] = boxes(full.marks)

    expect(full.marks).toMatch(/<g class="h-brief"><path class="h-line h-frame"[^>]*\/><\/g><g class="h-body"><path class="h-line h-frame"/)
    expect(standby).toEqual(brief)
    expect([whole?.left, whole?.right]).toEqual([-11.5, 303.5])
    expect(full.style).toContain('.h-brief{display:none}')
    expect(full.style).toMatch(/@media \(max-width:\d+px\)\{\.h-body\{display:none\}\.h-brief\{display:inline\}\}/)

    // Under the last row, whatever the last section is.
    const withJobs = hudOf(view({ mission, jobs: [{ id: 'j', label: 'Build', startedAt: T0 - MINUTE, etaMs: null }] })).marks
    const [, lower] = boxes(withJobs)

    for (const [box, marks] of [[whole, full.marks], [lower, withJobs]] as const) {
      expect((box?.bottom ?? 0) - lowestRow(marks)).toBeGreaterThan(8)
      expect((box?.bottom ?? 0) - lowestRow(marks)).toBeLessThan(20)
    }

    expect(lower?.bottom ?? 0).toBeGreaterThan(whole?.bottom ?? 0)
  })

  test('the ground the app shows between two drawings of the backdrop is the backdrop’s own black', () => {
    // `gray-850` is the cards' surface, which the app paints behind the conversation while it has no backdrop to show.
    expect((LOOK.colors?.inputs.dark as Record<string, string> | undefined)?.['gray-850']).toBe('#000000')
    expect(backdropOf({ style: '', marks: '' }, { style: '', marks: '' }, FIELD)).toContain('<rect width="100%" height="100%" fill="#000"/>')
    // And the palette is still one the desktop app paints.
    expect(UNPAINTED).toBeUndefined()
  })
})

describe('the scenes', () => {
  const idle: SceneView = { now: T0, isWorking: false, turnStartedAt: null, turnEndedAt: null, pulse: null, tally: NO_TALLY.counts, stepDoneAt: null, retraceMs: RETRACE }
  const working: SceneView = { ...idle, isWorking: true, turnStartedAt: T0 - MINUTE }

  test('a loop stays where the clock puts it across redraws', () => {
    expect(phase(25_000, 10_000)).toBe('-5.000s')
    expect(phase(35_000, 10_000)).toBe('-5.000s')
  })

  test('a redraw shows the animated layer from its first frame: the swap from the still is over before it', () => {
    for (const layer of ['m-live', 'm-still']) {
      const [, duration, delay, unit] = new RegExp(`\\.${layer}\\{[^}]*animation:m-(?:show|hide) (\\d+)ms linear (-?[\\d.]+)(ms|s) both`).exec(MOTION) ?? []
      const delayMs = Number(delay) * (unit === 's' ? 1_000 : 1)

      // A swap starting with the drawing left its first frame on the still: the clock as a time of day, the last call's lane lit whole.
      expect(Number.isFinite(delayMs) && delayMs + Number(duration) <= 0).toBe(true)
    }

    // With animations off, as the app has them for a still, the live layer stays hidden.
    expect(MOTION).toContain('.m-live{visibility:hidden;')
  })

  test('a call on a lane being drawn again waits for its line to grow back, and a still lights the lane once it is whole', () => {
    // 1.85 s into a cycle, EXEC is 450 of its 1009 ms grown: a call on it now leaves the spark in 559 ms.
    const at = CYCLE + RETRACE + 1_850
    const fired = sceneOf('relay', { ...working, now: at, pulse: { channel: 'exec', at, failedAt: null } }).marks

    expect(fired).toMatch(/r-comet[^>]*animation-delay:559ms/)
    // READ is whole by then: its call goes at once.
    expect(sceneOf('relay', { ...working, now: at, pulse: { channel: 'read', at: at - 300, failedAt: null } }).marks).toMatch(/r-comet[^>]*animation-delay:-300ms/)

    // A still shows EXEC growing back, not lit whole over it, and lights it once it is whole.
    expect(withoutLive(fired)).not.toContain('r-held')
    expect(withoutLive(sceneOf('relay', { ...working, now: at + 600, pulse: { channel: 'exec', at, failedAt: null } }).marks)).toContain('r-held')

    // A call failing on it then flashes red once it is whole.
    expect(sceneOf('relay', { ...working, now: at, pulse: { channel: 'exec', at: at - 10_000, failedAt: at } }).marks).toContain(
      'fill="#e5484d" style="animation:r-flash 1800ms ease-out 559ms both"',
    )
  })

  test('each tool has its channel, and what is not the session’s own reaches outside it', () => {
    expect(['Read', 'Grep', 'Edit', 'Write', 'Bash', 'PowerShell', 'Agent', 'Skill'].map(channelOf)).toEqual([
      'read',
      'read',
      'write',
      'write',
      'exec',
      'exec',
      'agent',
      'agent',
    ])
    expect(['mcp__github__create_issue', 'WebFetch', 'SomethingNew'].map(channelOf)).toEqual(['link', 'link', 'link'])
  })

  test('a call sends one pulse up its own lane, timed from the call and not from the redraw', () => {
    const fired = sceneOf('relay', { ...working, pulse: { channel: 'exec', at: T0 - 300, failedAt: null } }).marks

    expect(count(fired, 'r-comet')).toBe(1)
    expect(fired).toMatch(/r-comet[^>]*animation-delay:-300ms/)
    // Only the lane the call went up is named.
    expect(count(fired, '>EXEC</text>')).toBe(LIT)
    expect(count(fired, '</text>')).toBe(LIT)
    expect(fired).not.toContain('#e5484d')
  })

  test('what moves is kept for an animated backdrop, and a still shows the latest call’s lane and node lit instead', () => {
    const fired = sceneOf('relay', { ...working, turnStartedAt: T0 - 100, stepDoneAt: T0 - 100, pulse: { channel: 'exec', at: T0 - 300, failedAt: null } }).marks
    const asStill = withoutLive(fired)

    expect(asStill).not.toMatch(/r-sig|r-shot|r-once|r-pen/)
    expect(asStill).toMatch(
      /<g class="m-still"><path class="r-ln r-held" [^>]*style="stroke:#e8845c"\/><circle [^>]*fill="#e8845c"\/><text class="r-label"[^>]*>EXEC<\/text><\/g>/,
    )
    // The still lets go of the lane when the session lets go of the pulse.
    expect(sceneOf('relay', { ...working, pulse: { channel: 'exec', at: T0 - 6_000, failedAt: null } }).marks).not.toContain('r-held')
  })

  test('a pulse that has run its course leaves nothing behind', () => {
    const rest = sceneOf('relay', working).marks

    expect(sceneOf('relay', { ...working, pulse: { channel: 'exec', at: T0 - 10_000, failedAt: null } }).marks).toBe(rest)
    expect(rest).not.toContain('r-comet')
  })

  test('a failed call lights its node in red after the pulse is gone', () => {
    const failed = sceneOf('relay', { ...working, pulse: { channel: 'link', at: T0 - 10_000, failedAt: T0 - 200 } }).marks

    expect(failed).toContain('fill="#e5484d"')
    expect(failed).not.toContain('r-comet')
    expect(count(failed, '>LINK</text>')).toBe(LIT)
    // Past the hold, neither the animated backdrop nor the still has anything of it left.
    expect(sceneOf('relay', { ...working, pulse: { channel: 'link', at: T0 - 20_000, failedAt: T0 - 7_000 } }).marks).not.toContain('#e5484d')
  })

  test('a turn starting strikes the spark, a step finishing runs up the nodes, and each passes', () => {
    const settled = sceneOf('relay', working).marks
    const starting = sceneOf('relay', { ...working, turnStartedAt: T0 - 100 }).marks
    const stepped = sceneOf('relay', { ...working, stepDoneAt: T0 - 100 }).marks

    expect(settled).not.toMatch(/r-flash|--r-grow/)
    expect(count(starting, 'stroke-dasharray="17"')).toBeGreaterThan(0)
    expect(starting).toContain('--r-grow:4.5')
    expect(count(stepped, 'r-flash')).toBe(5)
    expect(sceneOf('relay', { ...working, stepDoneAt: T0 - 60_000 }).marks).toBe(settled)
  })

  test('idle and working are told apart, and a turn ending cools the spark', () => {
    expect(sceneOf('relay', idle).style).not.toBe(sceneOf('relay', working).style)
    expect(sceneOf('relay', { ...idle, turnEndedAt: T0 - 200 }).marks).toContain('r-cool')
    expect(sceneOf('relay', { ...idle, turnEndedAt: T0 - 60_000 }).marks).not.toContain('r-cool')
  })

  test('brackets stand off the spark while the session waits and close on it while a turn runs', () => {
    const aim = (view: SceneView) => /<path class="r-ln r-aim" d="([^"]*)" style="([^"]*)"\/>/.exec(sceneOf('relay', view).marks)
    const [waiting, running] = [aim(idle), aim(working)]

    // The same four corners, which a still shows where they rest: stood off, or closed.
    expect(count(waiting?.[1] ?? '', 'M')).toBe(4)
    expect(waiting?.[1]).toBe(running?.[1])
    expect(waiting?.[2]).toContain('transform:scale(1.13)')
    expect(running?.[2]).not.toMatch(/scale|animation/)

    // The move between the two is timed from the turn's start or end, not from the redraw, and is over once made.
    expect(aim({ ...working, turnStartedAt: T0 - 100 })?.[2]).toMatch(/animation:r-lock 420ms [^;]* -100ms both$/)
    expect(aim({ ...idle, turnEndedAt: T0 - 100 })?.[2]).toMatch(/transform:scale\(1\.13\);animation:r-lock 420ms [^;]* -100ms both reverse$/)
    expect(aim({ ...idle, turnEndedAt: T0 - 60_000 })?.[2]).not.toContain('animation')
    expect(sceneOf('relay', working).style).toContain('@keyframes r-lock{from{transform:scale(1.13)}to{transform:scale(1)}}')
    expect(sceneOf('relay', working).style).toContain('.r-aim{animation:none!important}')
  })

  test('the first scene is kept as it was: it shows a turn running and nothing of what happens within it', () => {
    const plain = sceneOf('traces', working)
    const busy = sceneOf('traces', { ...working, pulse: { channel: 'exec', at: T0 - 100, failedAt: T0 - 50 }, stepDoneAt: T0 - 100, turnStartedAt: T0 - 100 })

    expect(busy).toEqual(plain)
    expect(count(plain.marks, 's-signal')).toBe(12)
    expect(sceneOf('traces', idle).style).not.toBe(plain.style)
  })

  test('a lane is named only while it is lit', () => {
    expect(sceneOf('relay', idle).marks).not.toContain('<text')
    expect(sceneOf('relay', working).marks).not.toContain('<text')
  })

  /** Each lane's ticks as `[x, y]` of their upper ends, for the lanes that have any, nearest the spark first. */
  const ticksOf = (marks: string) =>
    [...marks.matchAll(/<path class="r-ln r-tick" d="([^"]*)"\/>/g)].map(found =>
      [...(found[1] ?? '').matchAll(/M([\d.]+) ([\d.]+)v/g)].map(tick => [Number(tick[1]), Number(tick[2])] as const),
    )

  test('counts are a turn’s: a call of another turn starts them over, and adding nothing changes nothing', () => {
    const first = tallyWith(tallyWith(tallyWith(NO_TALLY, 100, { read: 1 }), 100, { read: 2, exec: 1 }), 100, { write: 1 })

    expect(first).toEqual({ turnAt: 100, counts: { read: 3, write: 1, exec: 1, link: 0, agent: 0 } })
    expect(tallyWith(first, 200, { link: 1 })).toEqual({ turnAt: 200, counts: { read: 0, write: 0, exec: 0, link: 1, agent: 0 } })
    // A call of an earlier turn, counted late, is no part of this one.
    expect(tallyWith(first, 50, { link: 1 })).toBe(first)
    // A write with no call to count, whatever turn it is said to be of, leaves the tally as it stands.
    expect(tallyWith(first, 200, {})).toBe(first)
    expect(tallyWith(first, null, NO_TALLY.counts)).toBe(first)
    expect(NO_TALLY).toEqual({ turnAt: null, counts: { read: 0, write: 0, exec: 0, link: 0, agent: 0 } })
  })

  test('the running turn shows its own counts, and between turns the last turn’s stay on show', () => {
    const tally = tallyWith(NO_TALLY, 100, { read: 2 })

    expect(countsFor(tally, 100).read).toBe(2)
    expect(countsFor(tally, null).read).toBe(2)
    // A new turn has carried nothing until its first call.
    expect(countsFor(tally, 200)).toEqual(NO_TALLY.counts)
  })

  test('each lane carries a tick for every call of the turn, strung back from its node in fives', () => {
    const still = { ...working, retraceMs: 0 }
    const drawn = ticksOf(sceneOf('relay', { ...still, tally: { read: 7, write: 0, exec: 2, link: 0, agent: 1 } }).marks)

    // A lane that has carried nothing has no ticks at all.
    expect(drawn.map(lane => lane.length)).toEqual([7, 2, 1])
    // From just short of the node back toward the spark, five apart, with a wider gap after each five.
    expect(drawn[0]?.map(([x]) => x)).toEqual([440.8, 435.8, 430.8, 425.8, 420.8, 412.8, 407.8])
    // Every lane's ticks stand in the same columns, each row across its own lane.
    expect(drawn[1]?.map(([x]) => x)).toEqual([440.8, 435.8])
    expect(drawn.map(lane => lane[0]?.[1])).toEqual([661, 493, 325])
    expect(sceneOf('relay', still).marks).not.toContain('r-tick')
  })

  test('in a long turn a tick stands for more calls, the same on every lane, and no lane outgrows its level stretch', () => {
    expect([0, 1, 15, 16, 30, 31, 75, 76, 150, 151, 1_000].map(tickWorthOf)).toEqual([1, 1, 1, 2, 2, 5, 5, 10, 10, 20, 100])

    const long = ticksOf(sceneOf('relay', { ...working, retraceMs: 0, tally: { read: 58, write: 31, exec: 22, link: 3, agent: 6 } }).marks)
    const longest = ticksOf(sceneOf('relay', { ...working, retraceMs: 0, tally: { read: 15_000, write: 1, exec: 0, link: 0, agent: 0 } }).marks)

    // Five calls a tick, and a lane with any call at all keeps one.
    expect(long.map(lane => lane.length)).toEqual([12, 7, 5, 1, 2])
    expect(longest.map(lane => lane.length)).toEqual([15, 1])
    // The shortest lane turns level at 338: its farthest tick stands clear of the bend.
    expect(Math.min(...(longest[0] ?? []).map(([x]) => x))).toBeGreaterThan(338 + 20)
  })

  test('a lane’s tally gives way with its line when the lane is drawn again, and is back when the line is', () => {
    const view = { ...working, now: CYCLE + RETRACE + 1_850, tally: { read: 1, write: 1, exec: 1, link: 1, agent: 1 } }
    const { marks } = sceneOf('relay', view)
    const half = withoutLive(marks)

    // Animated: each lane's ticks are in the group that gives way, beside the resting line.
    expect(count(marks, 'class="r-rest"')).toBe(8)
    expect([...marks.matchAll(/<g class="r-rest" style="[^"]*"><path class="r-ln r-trace" d="[^"]*"\/><path class="r-ln r-tick"/g)]).toHaveLength(5)
    // A still: the two lanes that are back have theirs; the one part-drawn and the two waiting have none, but for the whole wire kept for reduced motion.
    expect(half).not.toMatch(/<g class="r-part">(?:<path [^>]*\/>)*<path class="r-ln r-tick"/)
    expect(count(half, 'r-tick')).toBe(2 + 3)
    expect([...half.matchAll(/<g class="r-whole"><path class="r-ln r-trace" d="[^"]*"\/><path class="r-ln r-tick"/g)]).toHaveLength(3)
  })

  test('part of a line is cut where its length says, through every corner', () => {
    const line = traceOf(
      [
        [0, 0],
        [0, 100],
        [50, 100],
      ],
      false,
    )

    expect(stretchOf(line, 0, 40)).toBe('M0 0L0 40')
    expect(stretchOf(line, 0, 120)).toBe('M0 0L0 100L20 100')
    expect(stretchOf(line, 90, 120)).toBe('M0 90L0 100L20 100')
    expect(stretchOf(line, -10, 500)).toBe(line.d)
    expect(stretchOf(line, 60, 60)).toBe('')
  })

  test('the lanes are drawn again from the spark in turn, each timed from the clock', () => {
    // 1.85 s into a cycle: the first two lanes are done, the third is half drawn, the last two have yet to start.
    const marks = sceneOf('relay', { ...working, now: CYCLE + RETRACE + 1_850 }).marks
    const clocks = [...marks.matchAll(/--r-at:(-[\d.]+s)/g)].map(found => found[1])

    // Five lanes 700 ms apart, then the riser's three lines half a cycle on.
    expect(clocks).toEqual(['-1.850s', '-1.150s', '-0.450s', '-44.750s', '-44.050s', '-24.350s', '-23.650s', '-22.950s'])
    expect(count(marks, 'class="r-pen"')).toBe(8)
    // Each line's lit front: a halo, a wake and a point.
    expect(count(marks, 'class="r-lead r-halo"')).toBe(8)
    expect(count(marks, 'class="r-lead r-wake"')).toBe(8)
    expect(count(marks, 'class="r-lead r-point"')).toBe(8)
    // Each line keeps its own keyframes: it is back when it is whole, and gives way when the first of its group starts.
    expect([...marks.matchAll(/class="r-rest" style="animation-name:(r-rest-[0-9])"/g)].map(found => found[1])).toEqual([
      'r-rest-0',
      'r-rest-1',
      'r-rest-2',
      'r-rest-3',
      'r-rest-4',
      'r-rest-5',
      'r-rest-6',
      'r-rest-7',
    ])
    // READ is 222 units long, drawn in 555 ms, and waits for no one; EXEC is 404 units, drawn in 1009 ms, after a wait of 1.4 s.
    expect(sceneOf('relay', working).style).toContain('@keyframes r-rest-0{0%,1.233%{opacity:0}1.236%,100%{opacity:1}}')
    expect(sceneOf('relay', working).style).toContain('@keyframes r-rest-2{0%,2.242%{opacity:0}2.244%{opacity:1}96.889%{opacity:1}96.891%,100%{opacity:0}}')
    // A redraw a moment later leaves each where the clock has it, not back at its start.
    expect(sceneOf('relay', { ...working, now: CYCLE + RETRACE + 1_950 }).marks).toContain('--r-at:-0.550s')
  })

  test('a still shows a line as far as it has been drawn by now, and whole where motion is unwanted', () => {
    const half = withoutLive(sceneOf('relay', { ...working, now: CYCLE + RETRACE + 1_850 }).marks)

    // The first two lanes are back, and the last two have given way and wait their turn.
    expect(count(half, 'class="r-part"')).toBe(3)
    expect(count(half, '<g class="r-part"></g>')).toBe(2)
    // The third leaves the top of the spark's ring and, 450 of its 1009 ms in, is 41% of its length up: the line so far, and its lit front.
    expect(half).toContain('<g class="r-part"><path class="r-ln r-trace" d="M292 758L292 590.6"/><path class="r-ln r-front" d="M292 602.6L292 590.6"/></g>')
    // The same wire whole, for a system that asks for reduced motion.
    expect(half).toMatch(/<g class="r-whole"><path class="r-ln r-trace" d="M292 758L292 520L316 496L447\.8 496"\/><circle class="r-ln r-node"/)
    expect(sceneOf('relay', working).style).toContain('@media (prefers-reduced-motion:reduce){.r-part{display:none}.r-whole{display:inline}}')

    const further = withoutLive(sceneOf('relay', { ...working, now: CYCLE + RETRACE + 2_050 }).marks)

    // 650 ms in, the front has turned the corner and runs on toward the node.
    expect(further).toContain('d="M292 758L292 520L316 496L335 496"')
    // Between turns every line is whole, and none is drawn twice.
    expect(withoutLive(sceneOf('relay', working).marks)).not.toContain('r-part')
    expect(count(withoutLive(sceneOf('relay', working).marks), 'class="r-ln r-node"')).toBe(5)
  })

  test('a line grows at an even pace, and a still puts its front where the animated drawing has it', () => {
    // Independent of the mod: CSS's cubic-bezier, solved by Newton's method from the control points the style names.
    const style = sceneOf('relay', working).style
    const named = /@keyframes r-draw-0\{0%\{[^}]*animation-timing-function:cubic-bezier\(([^)]+)\)/.exec(style)?.[1]
    const [x1, y1, x2, y2] = (named ?? '').split(',').map(Number)
    const bezier = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3
    const css = (t: number) => {
      let s = t

      for (let step = 0; step < 20; step++) {
        const slope = 3 * (x1 ?? 0) * (1 - s) ** 2 + 6 * ((x2 ?? 0) - (x1 ?? 0)) * s * (1 - s) + 3 * (1 - (x2 ?? 0)) * s ** 2
        s -= (bezier(x1 ?? 0, x2 ?? 0, s) - t) / slope
      }

      return bezier(y1 ?? 0, y2 ?? 0, s)
    }

    expect(named).toBeDefined()
    // The lit front is timed by the same curve as the line.
    expect(style).toContain(`@keyframes r-lead-0{0%{stroke-dashoffset:var(--r-from);opacity:1;animation-timing-function:cubic-bezier(${named})}`)

    for (const t of [0.05, 0.2, 0.5, 0.65, 0.9]) {
      expect(Math.abs(grownAt(t) - css(t))).toBeLessThan(0.0001)
    }

    expect(grownAt(0)).toBe(0)
    expect(grownAt(1)).toBe(1)
    expect(grownAt(-1)).toBe(0)
    expect(grownAt(2)).toBe(1)

    // Never faster than 1.7 times its average, and never still or backward before it arrives.
    const shares = Array.from({ length: 1001 }, (_, step) => grownAt(step / 1000))
    const speeds = shares.slice(1).map((share, step) => (share - (shares[step] ?? 0)) * 1000)

    expect(Math.max(...speeds)).toBeLessThan(1.7)
    expect(Math.min(...speeds)).toBeGreaterThan(0)
  })

  test('the line being drawn and each layer of its lit front keep one front', () => {
    const marks = sceneOf('relay', { ...working, now: CYCLE + RETRACE + 1_850 }).marks
    const wires = marks.split('<g style="--r-at:').slice(1)

    expect(wires).toHaveLength(8)

    for (const wire of wires) {
      const parts = [...wire.matchAll(/class="(r-pen|r-lead [a-z-]+)"[^>]*stroke-dasharray="([\d.]+) [\d.]+" style="--r-from:([-\d.]+);--r-to:([-\d.]+);animation-name:/g)]
      // A dash `n` long ends `n - offset` along the line: at the start before it moves, at the end once it has.
      const starts = parts.map(([, , dash, from]) => Math.round((Number(dash) - Number(from)) * 10) / 10)
      const ends = parts.map(([, , dash, , to]) => Math.round((Number(dash) - Number(to)) * 10) / 10)

      expect(parts).toHaveLength(4)
      expect(new Set(starts)).toEqual(new Set([0]))
      expect(new Set(ends).size).toBe(1)
      expect(ends[0]).toBeGreaterThan(100)
    }
  })

  test('with no cycle the lanes are simply there', () => {
    const fixed = sceneOf('relay', { ...working, retraceMs: 0 })

    expect(fixed.marks).not.toMatch(/r-pen|r-part|r-whole/)
    expect(fixed.style).not.toContain('r-draw')
    expect(count(withoutLive(fixed.marks), 'class="r-ln r-node"')).toBe(5)
    expect(count(fixed.marks, 'r-sig r-head')).toBe(12)
  })

  test('the cycle comes from the setting, and the session is told when a line is next part-drawn', () => {
    expect([45, 5, 0, -3, Number.NaN].map(retraceMsOf)).toEqual([45_000, 20_000, 0, 0, 0])

    // Lanes for the first 4.3 s of a cycle, until AGENT, the longest and last, is whole; the riser for 2.76 s from its middle.
    expect(retraceWaitOf('relay', CYCLE + 1_000, RETRACE)).toBe(0)
    expect(retraceWaitOf('relay', CYCLE + 4_300, RETRACE)).toBe(0)
    expect(retraceWaitOf('relay', CYCLE + 4_400, RETRACE)).toBe(18_100)
    expect(retraceWaitOf('relay', CYCLE + 23_000, RETRACE)).toBe(0)
    expect(retraceWaitOf('relay', CYCLE + 30_000, RETRACE)).toBe(15_000)
    expect(retraceWaitOf('relay', CYCLE + 1_000, 0)).toBeNull()
    expect(retraceWaitOf('traces', CYCLE + 1_000, RETRACE)).toBeNull()
  })

  test('the relay paints nothing that fills the field, which the app would blank the backdrop to rasterise', () => {
    const drawn = sceneOf('relay', { ...working, turnStartedAt: T0 - 100, stepDoneAt: T0 - 100, pulse: { channel: 'agent', at: T0 - 100, failedAt: T0 - 50 } })
    const ground = /<path class="r-ln r-cross" d="([^"]*)"\/>/.exec(drawn.marks)

    expect(drawn.marks + drawn.style).not.toMatch(/<pattern|<mask|<filter|<image|filter:|mask:|url\(/)
    // A texture of a few crosses, each two strokes of one path.
    expect(ground).not.toBeNull()
    expect(count(ground?.[1] ?? '', 'M')).toBeLessThanOrEqual(64)
  })

  test('no cross stands in the top of the right margin, where the HUD is', () => {
    const ground = /<path class="r-ln r-cross" d="([^"]*)"\/>/.exec(sceneOf('relay', idle).marks)
    // Each cross starts with its level stroke, from five units left of its centre.
    const centres = [...(ground?.[1] ?? '').matchAll(/M(\d+) (\d+)h10/g)].map(found => [Number(found[1]) + 5, Number(found[2])] as const)
    const onRight = centres.filter(([x]) => x > FIELD.width / 2)

    expect(centres.length - onRight.length).toBeGreaterThan(onRight.length)
    expect(onRight.length).toBeGreaterThan(0)
    expect(onRight.filter(([, y]) => y < 400)).toEqual([])
  })

  test('a whole backdrop fits what a surface will draw', () => {
    const busiest: SceneView = { ...working, turnStartedAt: T0 - 100, stepDoneAt: T0 - 100, pulse: { channel: 'agent', at: T0 - 100, failedAt: T0 - 50 } }
    const hud = hudOf({ now: T0, mode: 'full', turnStartedAt: T0 - 100, mission: null, deploy: null, jobs: [], usage: [] })

    expect(backdropOf(sceneOf('relay', busiest), hud, FIELD).length).toBeLessThan(131_072)
  })
})

describe('in a session', () => {
  const BACKDROP = {
    plugin: 'blackline',
    surface: 'desktop',
    component: 'Backdrop',
    requestId: 'backdrop',
    props: { scene: 'blackline', plugin: 'blackline', glass: { blur: 0, opacity: 0.3 } },
  } as const

  type World = { toasts: string[]; themes: unknown[]; tools: string[]; nextTaskId: string | undefined; isFailing: boolean }

  async function started($: Engine, on: On, entrypoint = 'claude-desktop', stored: Record<string, unknown> = {}, env: Record<string, string> = {}) {
    const world: World = { toasts: [], themes: [], tools: [], nextTaskId: undefined, isFailing: false }
    const clock = mock.clock(on, { now: T0 })

    mock.store(on, stored)
    mock.env(on, { CLAUDE_CODE_ENTRYPOINT: entrypoint, ...env })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.id', () => ({ value: ID }))
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('theme.set', (_, e) => {
      world.themes.push(e)

      return { value: { isDrawn: true, requestId: 'backdrop' } } as never
    })
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('tool.register', (_, e) => {
      world.tools.push(e.name)

      return { value: undefined } as never
    })
    on('ui.toast', (_, e) => {
      world.toasts.push(e.text)

      return { value: undefined }
    })
    on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
    on('tool.call', (_, e) =>
      e.tool === 'Bash' && world.nextTaskId !== undefined
        ? ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: world.nextTaskId }, text: 'in background' } as never)
        : ({ result: {}, text: '', ...(world.isFailing ? { isError: true } : {}) } as never),
    )

    await $.session.start({ cwd: 'D:/work', surface: 'desktop', isInteractive: false })
    // boot is not awaited by session.start: let it finish.
    await clock.advance(1)

    return { world, clock }
  }

  const source = async ($: Engine) => {
    const ui = await $.ui.mount(BACKDROP)
    const drawn = String((await ui.find({ type: 'Svg' }))?.props.source ?? '')

    await ui.unmount()

    return drawn
  }

  /** How many ticks each lane carries as a still shows the backdrop, for the lanes that have any, nearest the spark first. */
  const tallied = async ($: Engine) =>
    [...withoutLive(await source($)).matchAll(/<path class="r-ln r-tick" d="([^"]*)"\/>/g)].map(found => count(found[1] ?? '', 'M'))

  test('the look is set once with its colors and its scene, and the report tool is the desktop app’s alone', async ($, on) => {
    const { world } = await started($, on)

    expect(world.themes).toHaveLength(1)
    expect(world.themes[0]).toMatchObject({ backdrop: { scene: 'blackline' }, overrideColorScheme: 'dark', colors: { label: 'Blackline' } })
    expect(world.tools).toEqual(['report_progress'])
  })

  test('the look is asked for before the rest of the start-up runs, and the kept scene is in place for the first drawing', async ($, on) => {
    const seen: number[] = []
    const themes: unknown[] = []

    // Beneath this mod: the rest of the start-up chain, which notes how many looks were asked for by the time it ran.
    on('session.start', (_, e) => {
      seen.push(themes.length)

      return { cwd: e.cwd }
    })
    on('theme.set', (_, e) => {
      themes.push(e)

      return { value: { isDrawn: true, requestId: 'backdrop' } } as never
    })
    mock.store(on, { scene: 'traces' })
    mock.env(on, { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })
    on('session.id', () => ({ value: ID }))
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('tool.register', () => ({ value: undefined }) as never)
    on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))

    const clock = mock.clock(on, { now: T0 })

    await $.session.start({ cwd: 'D:/work', surface: 'desktop', isInteractive: false })
    await clock.advance(1)

    expect(seen).toEqual([1])
    expect(themes).toHaveLength(1)
    // The traces scene draws `s-signal` marks; the relay none.
    expect(await source($)).toContain('s-signal')
  })

  /** Engine and Companion stand-ins for the usage readings; `answer` is what the Companion's port says, or a promise that never settles. */
  function usageWorld(on: On, answer: (() => unknown) | 'hangs' | 'down' = 'down') {
    const asked = { read: [] as string[], fetched: [] as string[] }

    on('session.usage', () => ({ value: { startedAt: T0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 20, resetsAt: '2026-11-16T14:00:00Z' }] } }) as never)
    on('session.measure', (_, e) => ({ changed: e.changed }) as never)
    on('fs.read', ((_: unknown, e: { path: string }) => {
      asked.read.push(e.path)

      return { value: /[\\/]\.claude-companion[\\/]config\.json$/.test(e.path) ? '{"port":4600}' : '' }
    }) as never)
    on('http.fetch', ((_: unknown, e: { url: string }) => {
      asked.fetched.push(e.url)

      if (answer === 'hangs') {
        return new Promise(() => undefined)
      }

      if (answer === 'down') {
        throw new Error('connect ECONNREFUSED 127.0.0.1:4600')
      }

      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(answer()) } }
    }) as never)

    return asked
  }

  const companionSays = (percent: number, fetchedAt = T0) => () => ({
    ok: true,
    fetchedAt,
    stale: false,
    windows: [
      { key: 'five_hour', label: '5-hour', percent, resetsAt: '2026-11-16T14:00:00Z' },
      { key: 'seven_day', label: 'Weekly', percent: 12, resetsAt: '2026-11-22T09:00:00Z' },
      { key: 'model:fable', label: 'Fable weekly', percent: 4, resetsAt: '2026-11-22T09:00:00Z' },
    ],
  })

  test('the plan’s limits come from the Companion’s port, Fable’s included, and are read again every minute', async ($, on) => {
    let percent = 22
    const asked = usageWorld(on, () => companionSays(percent)())
    const { clock } = await started($, on, 'claude-desktop', {}, { USERPROFILE: 'C:/Users/someone' })

    await clock.advance(1)
    // The port the Companion wrote to its config in the profile, not its default.
    expect(asked.read).toHaveLength(1)
    expect(asked.read[0]?.replace(/\\/g, '/')).toBe('C:/Users/someone/.claude-companion/config.json')
    expect(asked.fetched).toEqual(['http://127.0.0.1:4600/usage'])

    const drawn = await source($)

    expect(drawn).toContain('FABLE WEEKLY')
    expect(drawn).toContain('>22%</tspan>')

    percent = 41
    await clock.advance(60_000)
    expect(asked.fetched).toHaveLength(2)
    expect(await source($)).toContain('>41%</tspan>')
  })

  test('the engine’s measure reaches the HUD, and a reading that moves nothing drawn writes nothing', async ($, on) => {
    const written: string[] = []

    on('state.set', ((_: unknown, e: { key: string }, next: (e: unknown) => unknown) => {
      written.push(e.key)

      return next(e)
    }) as never)
    usageWorld(on)

    const { clock } = await started($, on)

    await clock.advance(1)
    // The engine's reading as the session starts, with no Companion to fill it in.
    expect(await source($)).toContain('>20%</tspan>')
    written.length = 0

    const measure = (percentUsed: number) =>
      $.session.measure({ context: {}, rateLimits: [{ kind: 'five_hour', percentUsed, resetsAt: '2026-11-16T14:00:00Z' }], changed: ['rateLimits'] } as never)

    await measure(20.3)
    expect(written).toEqual([])

    await measure(27)
    expect(written).toEqual(['usage'])
    expect(await source($)).toContain('>27%</tspan>')
  })

  test('a Companion that hangs is given up, and the engine’s figures stand', async ($, on) => {
    const asked = usageWorld(on, 'hangs')
    const { clock } = await started($, on)

    await clock.advance(3_000)
    // Given up: the next minute's read goes out rather than waiting behind the first.
    await clock.advance(60_000)
    // With no home to find a config in, the Companion's default port; no read of a drive's root.
    expect(asked.read).toEqual([])
    expect(asked.fetched).toEqual(['http://127.0.0.1:4517/usage', 'http://127.0.0.1:4517/usage'])
    expect(await source($)).toContain('>20%</tspan>')
    expect(await source($)).not.toContain('FABLE')
  })

  test('a terminal session gets no second report tool', async ($, on) => {
    const { world } = await started($, on, 'cli')

    expect(world.tools).toEqual([])
  })

  test('the task list reaches the backdrop, and the wrap-up finishes it', async ($, on) => {
    const { clock } = await started($, on)

    await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Read the code', status: 'in_progress' }, { content: 'Fix the bug', status: 'pending' }] } as never)
    expect(await source($)).toContain('ELAPSED · 0/2')

    await clock.advance(2 * MINUTE)
    await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', advance: true } as never)

    const paced = await source($)

    expect(paced).toContain('ETA ≈ · 1/2')
    expect(paced).toContain('Fix the bug')

    await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'done' } as never)
    expect(await source($)).toContain('DONE · 2/2')
  })

  test('a subagent’s task list is not the session’s', async ($, on) => {
    await started($, on)
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Its own step', status: 'in_progress' }], agentId: 'a1' } as never)

    expect(await source($)).not.toContain('Its own step')
  })

  test('a report sets the goal and ETA and answers with the pace', async ($, on) => {
    await started($, on)

    const answered = await $.tool.call({ tool: 'mcp__blackline__report_progress', goal: 'Ship the fix', now: 'reading', eta_minutes: 6 } as never)
    const drawn = await source($)

    expect(String((answered as { result?: unknown }).result)).toContain('Your ETA: 6m.')
    expect(drawn).toContain('Ship the fix')
    expect(drawn).toContain('ETA<')
  })

  test('a foreground deploy runs from the call to its return and is remembered', async ($, on) => {
    const { world } = await started($, on)

    await $.tool.call({ tool: 'PowerShell', command: '.\\scripts\\deploy_fast.ps1 -SkipLoginCheck' } as never)

    expect(world.toasts).toEqual(['Workshop deploy finished in 0s'])
    expect(await source($)).toContain('done in 0s')
  })

  test('a backgrounded deploy runs until its notification, then is taken down', async ($, on) => {
    const { world, clock } = await started($, on)

    world.nextTaskId = 'b9'
    await $.tool.call({ tool: 'Bash', command: 'npm run deploy:fast', run_in_background: true } as never)
    await clock.advance(3 * MINUTE)
    expect(await source($)).toContain('DEPLOY')
    expect(world.toasts).toEqual([])

    await $.session.append({
      door: 'queue',
      origin: { kind: 'engine' },
      uuid: 'u1',
      message: { type: 'user', role: 'user', content: [{ type: 'text', text: '<task-notification><task-id>b9</task-id><status>failed</status></task-notification>' }] },
    } as never)
    expect(world.toasts).toEqual(['Workshop deploy failed after 3m'])
    expect(await source($)).toContain('failed after 3m')

    await clock.advance(2 * MINUTE)
    expect(await source($)).not.toContain('DEPLOY')
  })

  /**
   * A folder of files the mod may list, stat and read, which a test rewrites
   * as a deploy writes its log. Paths are held with forward slashes; the
   * engine hands them over in the platform's own spelling.
   */
  function filesWorld(on: On, entries: [string, string, number][]) {
    const files = new Map(entries.map(([path, text, mtimeMs]) => [path, { text, mtimeMs }]))
    const slashed = (path: string) => path.replace(/\\/g, '/')
    const found = (path: string) => {
      const file = files.get(slashed(path))

      if (file === undefined) {
        throw new Error(`ENOENT: ${path}`)
      }

      return file
    }

    on('session.cwd', () => ({ value: 'D:\\work' }))
    on('fs.list', ((_: unknown, e: { path: string }) => ({
      value: [...files]
        .filter(([path]) => path.startsWith(`${slashed(e.path)}/`))
        .map(([path, file]) => ({ name: path.slice(slashed(e.path).length + 1), kind: 'file', size: file.text.length, mtimeMs: file.mtimeMs, isLink: false })),
    })) as never)
    on('fs.stat', ((_: unknown, e: { path: string }) => {
      const file = found(e.path)

      return { value: { kind: 'file', size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
    }) as never)
    on('fs.read', ((_: unknown, e: { path: string }) => ({ value: found(e.path).text })) as never)

    return files
  }

  const DAY = 24 * 60 * MINUTE
  const LOGS = 'D:/work/applogs/deploys'
  const ROUTINE = 'mkdir -p applogs/deploys && npm run deploy:fast > applogs/deploys/deploy.log 2>&1; echo "EXIT=$?"'

  const notified = (taskId: string, status: string) =>
    ({
      door: 'queue',
      origin: { kind: 'engine' },
      uuid: `u-${taskId}`,
      message: { type: 'user', role: 'user', content: [{ type: 'text', text: `<task-notification><task-id>${taskId}</task-id><status>${status}</status></task-notification>` }] },
    }) as never

  test('a deploy is followed through the stages its log reaches, each timed by the logs found beside it', async ($, on) => {
    const files = filesWorld(on, [
      [`${LOGS}/deploy.log`, DEPLOY_LOG.join('\n'), T0 - DAY],
      [`${LOGS}/deploy-cached.log`, CACHED_LOG.join('\n'), T0 - 2 * DAY],
      [`${LOGS}/buildonly-1.log`, BUILD_ONLY_LOG.join('\n'), T0 - 3 * DAY],
      // Not a log, though it holds one: read, its build would make a third.
      [`${LOGS}/notes.txt`, DEPLOY_LOG.join('\n').replaceAll('x7Fq2LmN9pRtV4wYb8KcZ', 'n0tALog'), T0 - DAY],
    ])
    const { world, clock } = await started($, on)
    const next = DEPLOY_LOG.map(line => line.replaceAll('x7Fq2LmN9pRtV4wYb8KcZ', 'n3wBuild'))

    world.nextTaskId = 'b9'
    await $.tool.call({ tool: 'Bash', command: ROUTINE, run_in_background: true } as never)

    // Until the log is written again it is the last deploy's, and says nothing of this one.
    await clock.advance(4_000)
    expect(await source($)).toContain('>1/8</text>')

    // Its first phases, 8 s in.
    files.set(`${LOGS}/deploy.log`, { text: logUpTo(next, 'Staging source'), mtimeMs: T0 + 8_000 })
    await clock.advance(4_000)
    expect(await source($)).toContain('>2/8</text>')

    // The log as it stands 76 s in, read at the next tick.
    await clock.advance(68_000)
    files.set(`${LOGS}/deploy.log`, { text: logUpTo(next, 'Building Next.js'), mtimeMs: T0 + 76_000 })
    await clock.advance(4_000)

    const ui = await $.ui.mount(BACKDROP)
    const svg = await ui.find({ type: 'Svg' })

    await ui.unmount()

    const drawn = String(svg?.props.source ?? '')

    expect(drawn).toContain('>5/8</text>')
    expect(drawn).toContain('>Building Next.js</text>')
    // The last deploy's log, read before this one emptied it, timed the build at 179 s, and the deploy before it at 114 s.
    expect(drawn).toContain('usual 2m')
    expect(String(svg?.props.alt ?? '')).toContain('Workshop deploy · 5/8 Building Next.js: ')

    await clock.advance(316_000)
    files.set(`${LOGS}/deploy.log`, { text: next.join('\n'), mtimeMs: T0 + 396_000 })
    await clock.advance(4_000)
    await $.session.append(notified('b9', 'completed'))

    expect(world.toasts).toEqual(['Workshop deploy finished in 7m'])

    // Its stages were kept as it finished: with its log gone, the next deploy's build is timed by three runs, two of them 179 s.
    files.delete(`${LOGS}/deploy.log`)
    world.nextTaskId = 'b10'
    await $.tool.call({ tool: 'Bash', command: ROUTINE, run_in_background: true } as never)
    files.set(`${LOGS}/deploy.log`, { text: logUpTo(DEPLOY_LOG, 'Building Next.js'), mtimeMs: T0 + 400_001 })
    await clock.advance(4_000)
    expect(await source($)).toContain('usual 3m')
  })

  test('a deploy whose log never shows its stages is timed as a whole, and one that fails says where', async ($, on) => {
    const files = filesWorld(on, [[`${LOGS}/deploy.log`, 'npm ERR! missing script: deploy:fast', T0]])
    const { world, clock } = await started($, on)

    world.nextTaskId = 'b1'
    await $.tool.call({ tool: 'Bash', command: ROUTINE, run_in_background: true } as never)
    await clock.advance(50_000)
    expect(await source($)).toContain('DEPLOY')
    expect(await source($)).not.toContain('/8</text>')
    await $.session.append(notified('b1', 'failed'))
    expect(world.toasts).toEqual(['Workshop deploy failed after 50s'])

    files.set(`${LOGS}/deploy.log`, { text: logUpTo(DEPLOY_LOG, 'Staging source'), mtimeMs: T0 + 60_000 })
    world.nextTaskId = 'b2'
    await clock.advance(10_000)
    await $.tool.call({ tool: 'Bash', command: ROUTINE, run_in_background: true } as never)
    files.set(`${LOGS}/deploy.log`, { text: logUpTo(DEPLOY_LOG, 'Staging source'), mtimeMs: T0 + 64_000 })
    await clock.advance(4_000)
    await $.session.append(notified('b2', 'failed'))
    expect(world.toasts.at(-1)).toBe('Workshop deploy failed after 4s (Staging source)')
  })

  test('/hud switches the HUD and says so', async ($, on) => {
    await started($, on)

    expect(await $.command.run({ command: 'hud', args: 'off' } as never)).toMatchObject({ text: 'The HUD is off.' })
    expect(await source($)).not.toContain('READY')
    expect(await $.command.run({ command: 'hud', args: 'sideways' } as never)).toMatchObject({ text: 'The HUD is off. Choose full, compact or off.' })
    expect(await $.command.run({ command: 'hud', args: '' } as never)).toMatchObject({ text: 'The HUD is full.' })
  })

  test('a tool call sends a pulse up its lane; the task list’s own calls send none', async ($, on) => {
    await started($, on)

    // The rule for a pulse is always in the style; its mark is there only while one is on its way.
    const comet = 'class="r-shot r-comet"'

    await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Only step', status: 'in_progress' }] } as never)
    expect(await source($)).not.toContain(comet)

    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)

    const drawn = await source($)

    expect(count(drawn, comet)).toBe(1)
    expect(count(drawn, '>READ</text>')).toBe(LIT)
  })

  test('a call left on show is let go, so a still does not keep its node lit', async ($, on) => {
    const { clock } = await started($, on)

    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)
    await clock.advance(3_000)
    // The pulse has run its course; only the still's lit name is left.
    expect(count(await source($), '>READ</text>')).toBe(1)

    await clock.advance(9_000)
    expect(count(await source($), '>READ</text>')).toBe(0)
  })

  test('calls in one burst share a pulse, and the next one after it gets its own', async ($, on) => {
    const { clock } = await started($, on)

    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)
    await clock.advance(50)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    expect(count(await source($), '>EXEC</text>')).toBe(0)

    await clock.advance(200)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)

    const drawn = await source($)

    expect(count(drawn, '>EXEC</text>')).toBe(LIT)
    expect(count(drawn, '>READ</text>')).toBe(0)
  })

  test('a turn’s calls are tallied on their lanes, stay on show once it ends, and the next turn starts over', async ($, on) => {
    const { clock } = await started($, on)

    await $.turn.start({ turnId: 't1' } as never)
    expect(await tallied($)).toEqual([])

    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)
    await clock.advance(500)
    await $.tool.call({ tool: 'Read', file_path: 'b.ts' } as never)
    await clock.advance(500)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    // The task list's own calls are no lane's.
    await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Only step', status: 'in_progress' }] } as never)
    expect(await tallied($)).toEqual([2, 1])

    await clock.advance(1_000)
    await $.turn.complete({ turnId: 't1', answer: 'done' } as never)
    expect(await tallied($)).toEqual([2, 1])

    await clock.advance(1_000)
    await $.turn.start({ turnId: 't2' } as never)
    expect(await tallied($)).toEqual([])

    await $.tool.call({ tool: 'Edit', file_path: 'a.ts' } as never)
    expect(await tallied($)).toEqual([1])
  })

  test('a call is one write of the backdrop’s state, its pulse and its count together', async ($, on) => {
    const written: string[] = []

    // Above the engine's own state: it hears each write this mod makes and passes it on.
    on('state.set', ((_: unknown, e: { key: string }, next: (e: unknown) => unknown) => {
      written.push(e.key)

      return next(e)
    }) as never)

    await started($, on)
    await $.turn.start({ turnId: 't1' } as never)
    written.length = 0

    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)
    expect(written).toEqual(['calls'])
    expect(await tallied($)).toEqual([1])
    expect(count(await source($), '>READ</text>')).toBe(LIT)
  })

  test('a call that shares another’s pulse is counted with the next write, not with a redraw of its own', async ($, on) => {
    const { clock } = await started($, on)

    await $.turn.start({ turnId: 't1' } as never)
    await $.tool.call({ tool: 'Read', file_path: 'a.ts' } as never)
    await clock.advance(50)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    // Nothing was written for it: the backdrop reads as the first call left it.
    expect(await tallied($)).toEqual([1])

    // The pulse is let go a few seconds on, and that write carries the count.
    await clock.advance(9_000)
    expect(await tallied($)).toEqual([1, 1])
    expect(count(await source($), '>READ</text>')).toBe(0)
  })

  test('a call that comes back failed lights its node in red', async ($, on) => {
    const { world, clock } = await started($, on)

    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    expect(await source($)).not.toContain('fill="#e5484d"')

    await clock.advance(500)
    world.isFailing = true
    await $.tool.call({ tool: 'mcp__github__create_issue' } as never).catch(() => undefined)

    const drawn = await source($)

    expect(drawn).toContain('fill="#e5484d"')
    expect(count(drawn, '>LINK</text>')).toBeGreaterThan(1)
  })

  test('a turn ending cools the spark, and the next one strikes it', async ($, on) => {
    const { clock } = await started($, on)

    await $.turn.start({ turnId: 't1' } as never)
    expect(await source($)).toContain('--r-grow:4.5')

    await clock.advance(10_000)
    await $.turn.complete({ turnId: 't1', answer: 'done' } as never)
    expect(await source($)).toContain('r-cool')
  })

  test('/scene switches the drawing, and the choice is there the next time', async ($, on) => {
    await started($, on)

    expect(await source($)).toContain('r-ray')
    expect(await $.command.run({ command: 'scene', args: 'traces' } as never)).toMatchObject({ text: 'The scene is traces.' })

    const saved = await source($)

    expect(saved).toContain('s-signal')
    expect(saved).not.toContain('r-ray')
    expect(await $.command.run({ command: 'scene', args: 'neon' } as never)).toMatchObject({ text: 'The scene is traces. Choose relay or traces.' })
    expect(await $.command.run({ command: 'scene', args: '' } as never)).toMatchObject({ text: 'The scene is relay.' })
  })

  test('a line being drawn again is redrawn through its turn, and the backdrop is left alone between', async ($, on) => {
    // The session starts ten seconds into a cycle: the riser's turn is 12.5 s off.
    const { clock } = await started($, on)
    const ui = await $.ui.mount(BACKDROP)
    const shown = async () => String((await ui.find({ type: 'Svg' }))?.props.source ?? '')
    const atRest = await shown()

    expect(atRest).not.toContain('class="r-part"')
    await clock.advance(12_000)
    expect(await shown()).toBe(atRest)

    // The turn opens with a redraw in which all three lines have given way.
    await clock.advance(600)
    expect(count(await shown(), '<g class="r-part"></g>')).toBe(3)

    // Then a redraw for each line, 700 ms apart: the first has the first line on its way out, the next the second.
    await clock.advance(700)

    const early = await shown()

    await clock.advance(700)

    const later = await shown()

    expect(count(early, 'class="r-ln r-front"')).toBe(1)
    expect(count(later, 'class="r-ln r-front"')).toBe(1)
    expect(later).not.toBe(early)

    // The last redraw falls past the end of the turn, with every line whole.
    await clock.advance(2_400)

    const done = await shown()

    expect(done).not.toContain('class="r-part"')
    await clock.advance(5_000)
    expect(await shown()).toBe(done)
    await ui.unmount()
  })

  test('a scene that draws no line again is never redrawn for one', async ($, on) => {
    const { clock } = await started($, on)

    await $.command.run({ command: 'scene', args: 'traces' } as never)

    const ui = await $.ui.mount(BACKDROP)
    const shown = async () => String((await ui.find({ type: 'Svg' }))?.props.source ?? '')
    const first = await shown()

    await clock.advance(13_500)
    expect(await shown()).toBe(first)
    await ui.unmount()
  })

  test('a kept choice of scene is restored at the start', async ($, on) => {
    await started($, on, 'claude-desktop', { scene: 'traces' })

    expect(await source($)).toContain('s-signal')
  })

  test('another mod’s backdrop is left to it', async ($, on) => {
    await started($, on)

    const ui = await $.ui.mount({ ...BACKDROP, props: { ...BACKDROP.props, plugin: 'someone-else' } })

    expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    await ui.unmount()
  })
})
