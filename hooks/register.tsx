import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Deploy, DeployStage, DeployStatus, HudMode, Mission, Pulse, StageRun, Tally, Usage, UsageWindow } from '../types'
import { NO_CALLS, NO_TALLY, PULSE_HOLD_MS, channelOf, countsFor, tallyWith } from './channel'
import {
  currentStageOf,
  deployLogOf,
  drawnDeployOf,
  expectedMsOf,
  historyOf,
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
  stageLabelOf,
  stageRunOf,
  stageRunsOf,
  stageRunsWith,
  stagesWith,
  textOf,
} from './deploy'
import type { DeployLog, DrawnDeploy } from './deploy'
import { backdropOf, hudOf } from './hud'
import type { HudView } from './hud'
import { LOOK, SCENE, UNPAINTED } from './look'
import {
  REPORT_DESCRIPTION,
  REPORT_SCHEMA,
  applyAdvance,
  applyFinish,
  applyMarks,
  applyReport,
  applySteps,
  durationText,
  etaOf,
  recapOf,
  reportOf,
  stepInputsOf,
} from './mission'
import { companionMissionOf, jobEndOf, jobLinesOf, missionWith } from './neighbours'
import { FIELD, RETRACE_STEP_MS, SCENE_NAMES, retraceMsOf, retraceWaitOf, sceneOf } from './scene'
import type { SceneView } from './scene'
import { NO_USAGE, companionPortOf, drawnOf, usageWith, windowsFromCompanion, windowsFromEngine } from './usage'

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const mission = atom({ plugin: 'blackline', key: 'mission' } as const, null, { shape: 'mission-1' })
const deploy = atom({ plugin: 'blackline', key: 'deploy' } as const, null, { shape: 'deploy-2' })
const jobs = atom({ plugin: 'blackline', key: 'jobs' } as const, [], { shape: 'jobs-1' })
const turnStartedAt = atom({ plugin: 'blackline', key: 'turnStartedAt' } as const, null)
const turnEndedAt = atom({ plugin: 'blackline', key: 'turnEndedAt' } as const, null)
const calls = atom({ plugin: 'blackline', key: 'calls' } as const, NO_CALLS, { shape: 'calls-1' })
const usage = atom({ plugin: 'blackline', key: 'usage' } as const, NO_USAGE, { shape: 'usage-1' })
const scene = atom({ plugin: 'blackline', key: 'scene' } as const, 'relay')
const hudMode = atom({ plugin: 'blackline', key: 'hudMode' } as const, 'full')
const beat = atom({ plugin: 'blackline', key: 'beat' } as const, 0)
const frame = atom({ plugin: 'blackline', key: 'frame' } as const, 0)

/** The desktop app's task list, the turn's wrap-up that checks it off, and the tool this mod answers. */
const PLAN_TOOL = 'mcp__ccd_turn__update_plan'
const WRAP_TOOL = 'mcp__ccd_turn__wrap_up'
const REPORT_TOOL = 'mcp__blackline__report_progress'
/** The tools that keep the task list. The HUD already moves for them, so they send no pulse of their own. */
const TASK_TOOLS: ReadonlySet<string> = new Set([PLAN_TOOL, WRAP_TOOL, 'TodoWrite'])

/**
 * Calls closer together than this share one pulse. Each pulse redraws the
 * backdrop, and a burst of parallel calls would redraw it once per call to
 * show what reads as a single flash anyway.
 */
const PULSE_GAP_MS = 150

/** How often the neighbours' state is read and a running deploy's row is moved on. */
const TICK_MS = 4_000

/** How long a finished deploy stays on show before its rows are taken down. */
const DEPLOY_LINGER_MS = 90_000

/**
 * How often Claude Companion's usage is read. It polls the account every five
 * minutes itself, so a minute keeps the HUD within a minute of it, at the
 * cost of a request on this machine.
 */
const USAGE_POLL_MS = 60_000
/** How long a read of the Companion may take before it is given up, so a hung one never piles reads up. */
const COMPANION_WAIT_MS = 3_000

const HISTORY_KEY = 'deployDurations'
/** How long each stage of the finished deploys took, read from their logs. */
const STAGE_HISTORY_KEY = 'deployStages'

/**
 * How long a deploy's log may hold none of its stamped lines before it is
 * taken for a file this mod cannot read, and the deploy is timed as a whole.
 * The script's first such line comes a few seconds in.
 */
const LOG_GRACE_MS = 45_000
/** How long before a deploy's start its log may have last been written and still be its own: the redirection empties it as the command starts. */
const LOG_FRESH_MS = 5_000
/** The most a file read may be (the engine refuses more): a deploy's log is tens of kilobytes. */
const LOG_MAX_BYTES = 4 * 1024 * 1024
/** How many of the logs beside a deploy's own are read for their stages, newest first. */
const PAST_LOGS_READ = 12

const MODE_KEY = 'hudMode'
const SCENE_KEY = 'scene'
const MODES: readonly HudMode[] = ['full', 'compact', 'off']

/** The choice a command's argument names, or the one after `current` when it names none. */
function chosenOf<T extends string>(names: readonly T[], current: T, asked: string): T | undefined {
  const wanted = asked.trim().toLowerCase()

  return wanted === '' ? names[(names.indexOf(current) + 1) % names.length] : names.find(one => one === wanted)
}

// Two other mods' session state, read as unknown data and checked by
// neighbours.ts. Their contracts are not this mod's to declare, and a
// dependency on either would stop the look loading on a machine without it,
// so the references stand outside the typed contract (hence the casts below).
const THEIR_JOBS = { plugin: 'job-watch', key: 'jobs' } as const
const THEIR_PLAN = { plugin: 'companion-bridge', key: 'plan' } as const

async function theirJobs($: EngineInterface): Promise<unknown> {
  const held = await $.state.get(THEIR_JOBS as never).catch(() => null)

  return (held as { value?: unknown } | null)?.value
}

async function theirPlan($: EngineInterface): Promise<unknown> {
  const held = await $.state.get(THEIR_PLAN as never).catch(() => null)

  return (held as { value?: unknown } | null)?.value
}

/** The mission to draw: this session's own, filled in from the companion's plan where that holds more. */
async function missionOf($: EngineInterface): Promise<Mission | null> {
  const [id, own, plan] = await Promise.all([$.session.id(), read($, mission), theirPlan($)])

  return missionWith(own !== null && own.sessionId === id ? own : null, companionMissionOf(plan, id))
}

// The reads below are made together, not one after another. A hook runs in a
// worker and each read is a round trip to the engine, so a drawing that read
// its dozen values in turn waited a dozen hops before it could even start:
// on every redraw, and on the first one after the app brings an idle session
// back, while the backdrop is still missing.

/** Everything the HUD shows, read in a render so a change to any of it redraws that render. */
async function viewOf($: EngineInterface): Promise<HudView> {
  const [now, mode, startedAt, drawn, running, listed, limits] = await Promise.all([
    $.clock.now(),
    read($, hudMode),
    read($, turnStartedAt),
    missionOf($),
    read($, deploy),
    read($, jobs),
    read($, usage),
  ])

  return { now, mode, turnStartedAt: startedAt, mission: drawn, deploy: running, jobs: listed, usage: limits.windows }
}

// The newest reading of each usage window, kept here as well as in `usage`.
// The state value is written only when the drawing would change, so the
// times it holds lag behind, and an older reading that drew the same must
// not then win over a newer one. The module's own: a reload starts it over
// from the state value.
let readings: Usage | null = null

/** Lays a reading of the usage windows over the newest held, and writes it only where the HUD would draw it differently. */
async function takeUsage($: EngineInterface, incoming: readonly UsageWindow[], isWholeAccount: boolean): Promise<void> {
  const held = await read($, usage)

  readings = usageWith(readings ?? held, incoming, isWholeAccount)

  if (drawnOf(readings) !== drawnOf(held)) {
    await update($, usage, () => readings ?? held)
  }
}

// Set while a read of the Companion is out: the start-up read and the timer
// may overlap, and a second read on top of a slow first would only repeat it.
let isReadingCompanion = false

/**
 * Claude Companion's usage, read from its loopback port. Nothing comes of a
 * Companion that is not running, is too old to have the route, or has its
 * usage bars switched off: the engine's own windows stand.
 */
async function readCompanion($: EngineInterface): Promise<void> {
  if (isReadingCompanion) {
    return
  }

  isReadingCompanion = true

  try {
    // Each name spelled out at its call: the engine lists the variables a module reads from its source.
    const [pinned, pinnedBefore, home, homeBefore, profile, posixHome] = await Promise.all([
      $.env.get('CLAUDE_COMP_PORT').catch(() => undefined),
      $.env.get('COMPANION_PORT').catch(() => undefined),
      $.env.get('CLAUDE_COMP_HOME').catch(() => undefined),
      $.env.get('CLAUDE_COMPANION_HOME').catch(() => undefined),
      $.env.get('USERPROFILE').catch(() => undefined),
      $.env.get('HOME').catch(() => undefined),
    ])
    // Where the Companion keeps its config: its own rule, in paths.js. With no
    // home to go by there is no config to read; a bare `/.claude-companion`
    // would resolve against the root of whatever drive the session runs on.
    const user = (profile ?? posixHome ?? '').trim()
    const folder = (home ?? homeBefore ?? '').trim() || (user === '' ? null : `${user}/.claude-companion`)
    const config = folder === null ? null : await $.fs.read(`${folder}/config.json`).catch(() => null)
    const port = companionPortOf(pinned ?? pinnedBefore, typeof config === 'string' ? config : null)
    let giveUp: () => void = () => {}
    const late = new Promise<null>(resolve => {
      giveUp = () => resolve(null)
    })
    const timer = $.clock.after(COMPANION_WAIT_MS, () => giveUp())
    const answer = await Promise.race([$.http.fetch(`http://127.0.0.1:${port}/usage`).catch(() => null), late])

    timer.cancel()

    if (answer === null || !answer.ok) {
      return
    }

    const windows = windowsFromCompanion(JSON.parse(answer.text))

    if (windows !== null) {
      await takeUsage($, windows, true)
    }
  } finally {
    isReadingCompanion = false
  }
}

/** The usage the session starts with: the engine's last reading, and the Companion's. */
async function seedUsage($: EngineInterface): Promise<void> {
  const [measured, now] = await Promise.all([$.session.usage().catch(() => null), $.clock.now()])

  if (measured !== null && measured.rateLimits.length > 0) {
    await takeUsage($, windowsFromEngine(measured.rateLimits, now), false)
  }

  await readCompanion($)
}

/** What the scene is told: the turn, the latest call and the turn's tally, when a step last finished, and how often to draw its lines again. */
async function sceneViewOf($: EngineInterface, view: HudView, retraceMs: number): Promise<SceneView> {
  const stepDoneAt = view.mission?.steps.reduce((latest, step) => Math.max(latest, step.doneAt ?? 0), 0) ?? 0
  const [held, endedAt] = await Promise.all([read($, calls), read($, turnEndedAt)])

  return {
    now: view.now,
    isWorking: view.turnStartedAt !== null,
    turnStartedAt: view.turnStartedAt,
    turnEndedAt: endedAt,
    pulse: held.pulse,
    tally: countsFor(held.tally, view.turnStartedAt),
    stepDoneAt: stepDoneAt > 0 ? stepDoneAt : null,
    retraceMs,
  }
}

// Calls that shared another's pulse and so wrote nothing (see PULSE_GAP_MS),
// still to be counted. They are added to the tally by the next write to
// `calls` that happens anyway: the next pulse, or the last one being let go a
// few seconds on. A write of their own would redraw the backdrop for a tick.
// The module's own, so a reload drops them: a burst missing from a tally.
let uncounted: Tally = NO_TALLY

/** The calls still to be counted, with none left waiting. Taken before a write, not within it: a write may be tried twice. */
function takeUncounted(): Tally {
  const waiting = uncounted

  uncounted = NO_TALLY

  return waiting
}

// The timer that waits for the scene's next part-drawn line or redraws the
// backdrop through one, and the count of times it has been set. They are this
// module's own, as the timer is: a reload cancels the timer and starts both
// over, and `session.start` sets it again.
let retraceTimer: { cancel: () => void } | null = null
let retraceSettings = 0
/** Whether this session has a backdrop at all. A terminal has none, and there is then nothing to redraw. */
let hasBackdrop = false

/**
 * Keeps a line that is being drawn again moving where the app shows the
 * backdrop as a still: asleep until the scene next has one part-drawn, then
 * redrawing at once and every `RETRACE_STEP_MS` until it is whole, then
 * asleep again.
 * Where the app animates the backdrop the redraws change nothing on screen,
 * every animation being timed from the clock; the session cannot tell which
 * it is, so it redraws either way.
 */
async function setRetrace($: EngineInterface, retraceMs: number): Promise<void> {
  // Set again by a change of scene while an earlier setting is still reading
  // the clock: only the latest may leave a timer, or two would redraw at once.
  const setting = ++retraceSettings

  retraceTimer?.cancel()
  retraceTimer = null

  const wait = retraceWaitOf(await read($, scene), await $.clock.now(), retraceMs)

  if (wait === null || setting !== retraceSettings) {
    return
  }

  const again = () => void setRetrace($, retraceMs).catch(() => undefined)

  if (wait > 0) {
    retraceTimer = $.clock.after(wait, again)
  } else if (!hasBackdrop) {
    // Nothing is drawn yet, and may never be: look again once this line is done.
    retraceTimer = $.clock.after(retraceMs / 4, again)
  } else {
    const redraw = () => update($, frame, count => (count + 1) % 1_000_000)

    retraceTimer = $.clock.every(RETRACE_STEP_MS, () => {
      void (async () => {
        await redraw()

        // Checked after the redraw: the last one must fall past the end, or the still would keep a line a step short of whole.
        if (retraceWaitOf(await read($, scene), await $.clock.now(), retraceMs) !== 0) {
          await setRetrace($, retraceMs)
        }
      })().catch(() => undefined)
    })
    // And once at the start, for the lines about to be drawn to give way before the first of them is.
    await redraw()
  }
}

/** The deploy's figures in words, for the summary and the row above the prompt: its stage when one is followed. */
function deployWordsOf(current: Deploy, now: number): { label: string; figure: string } {
  const progress = progressOf(current, now)
  const stage = current.stages[progress.stage]
  const percent = `${Math.floor(progress.fraction * 100)}%`

  if (stage === undefined) {
    return {
      label: 'Workshop deploy',
      figure: `${percent} · ${progress.remainingMs > 0 ? `~${durationText(progress.remainingMs)} left` : `${durationText(progress.overMs)} over the usual ${durationText(current.expectedMs)}`}`,
    }
  }

  return {
    label: `Workshop deploy · ${progress.stage + 1}/${current.stages.length} ${stageLabelOf(stage.key)}`,
    figure: `${percent} · ~${durationText(progress.remainingMs)} left${progress.overMs > 0 ? ` · ${durationText(progress.overMs)} over usual` : ''}`,
  }
}

/** The HUD in words, for a reader that cannot see the drawing. */
function summaryOf(view: HudView): string {
  const limits = view.usage.length === 0 ? '' : `. Used: ${view.usage.map(window => `${window.label} ${Math.round(window.percent)}%`).join(', ')}`
  const words = view.deploy?.status === 'running' ? deployWordsOf(view.deploy, view.now) : null
  const deploying = words === null ? '' : `. ${words.label}: ${words.figure}`

  if (view.mission === null) {
    return `${view.turnStartedAt === null ? 'Ready' : 'Working'}${deploying}${limits}`
  }

  const eta = etaOf(view.mission)

  return (
    `${view.mission.goal || 'Session'}: ` +
    `${view.mission.steps.filter(step => step.status === 'done').length} of ${view.mission.steps.length} steps done` +
    (eta === null ? '' : `, ${durationText(Math.abs(eta.at - view.now))} ${eta.at >= view.now ? 'left' : 'over'}`) +
    deploying +
    limits
  )
}

/** The plan as a deploy starts it: the first stage begins with the script. */
function startedPlanOf(plan: readonly DeployStage[], startedAt: number): DeployStage[] {
  return plan.map((stage, index) => (index === 0 ? { ...stage, startedAt } : stage))
}

/** A log file's stages, or null for a file that is missing, too big to read or holds none. */
async function logAt($: EngineInterface, path: string): Promise<DeployLog | null> {
  const text = await $.fs.read(path).catch(() => null)

  return typeof text === 'string' ? deployLogOf(text) : null
}

/**
 * The deploy's log as it stands: the first of its files written since it
 * started that holds its stamped lines. A file last written before is an
 * earlier deploy's, and would show this one finished before it began.
 */
async function deployLogNow($: EngineInterface, current: Deploy): Promise<DeployLog | null> {
  for (const path of current.logs) {
    const stat = await $.fs.stat(path).catch(() => null)

    if (stat !== null && stat.kind === 'file' && stat.size <= LOG_MAX_BYTES && stat.mtimeMs >= current.startedAt - LOG_FRESH_MS) {
      const log = await logAt($, path)

      if (log !== null) {
        return log
      }
    }
  }

  return null
}

/**
 * Takes the finished deploys' logs that sit beside the files a deploy is
 * about to write into the stage history, and answers it. Read before the
 * deploy runs: its redirection empties its own log, which until then is the
 * last deploy's. A log read before is the same build and is not counted again.
 */
async function harvestLogs($: EngineInterface, targets: readonly string[]): Promise<StageRun[]> {
  const folders = [...new Set(targets.map(path => path.slice(0, Math.max(0, path.lastIndexOf('/')))).filter(folder => folder !== ''))]
  const listed = await Promise.all(
    folders.map(async folder => (await $.fs.list(folder).catch(() => [])).map(entry => ({ ...entry, path: `${folder}/${entry.name}` }))),
  )
  const logs = listed
    .flat()
    .filter(entry => entry.kind === 'file' && /\.log$/i.test(entry.name) && entry.size > 0 && entry.size <= LOG_MAX_BYTES)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, PAST_LOGS_READ)
  const found = await Promise.all(
    logs.map(async entry => {
      const log = await logAt($, entry.path)

      return log === null ? null : stageRunOf(log, entry.mtimeMs)
    }),
  )
  const stored = await $.store.get(STAGE_HISTORY_KEY).catch(() => null)
  const runs = stageRunsWith(
    stored,
    found.filter((run): run is StageRun => run !== null),
  )

  if (JSON.stringify(runs) !== JSON.stringify(stageRunsOf(stored))) {
    await $.store.set(STAGE_HISTORY_KEY, runs).catch(() => undefined)
  }

  return runs
}

/** Whether a held deploy is still the running one a check began with: a later deploy, or its end, may have replaced it meanwhile. */
function isStillRunning(held: Deploy | null, current: Deploy): held is Deploy {
  return held !== null && held.startedAt === current.startedAt && held.status === 'running'
}

/** Moves a deploy on to the stage its log has reached. Answers whether it wrote, which redraws the HUD anyway. */
async function followDeploy($: EngineInterface, current: Deploy, now: number): Promise<boolean> {
  if (current.stages.length === 0) {
    return false
  }

  const log = await deployLogNow($, current)

  if (log === null) {
    if (now - current.startedAt < LOG_GRACE_MS) {
      return false
    }

    // Nothing this mod can read where its output goes: timed as a whole from here on.
    await update($, deploy, held => (isStillRunning(held, current) ? { ...held, stages: [] } : held))

    return true
  }

  if (JSON.stringify(stagesWith(current.stages, log, current.startedAt, now)) === JSON.stringify(current.stages)) {
    return false
  }

  await update($, deploy, held => (isStillRunning(held, current) ? { ...held, stages: stagesWith(held.stages, log, held.startedAt, now) } : held))

  return true
}

// What the backdrop last drew of the running deploy, noted as it draws, so
// the timer can tell when a still's bar has fallen behind. The module's own:
// a reload starts it over, which redraws once.
let deployDrawn: DrawnDeploy | null = null

/** Redraws the backdrop when the deploy it shows has moved a step on from what it drew; the CSS that moves it between redraws is lost on a still. */
async function redrawIfBehind($: EngineInterface, current: Deploy, now: number): Promise<void> {
  if (hasBackdrop && (await read($, hudMode)) === 'full' && isDrawnBehind(deployDrawn, current, now)) {
    await update($, frame, count => (count + 1) % 1_000_000)
  }
}

async function endDeploy($: EngineInterface, status: DeployStatus): Promise<void> {
  const now = await $.clock.now()
  const before = await read($, deploy)
  // Read once more for the stage it ended in and, when it finished, how long each took: the timer reads it only every few seconds.
  const log = before !== null && before.status === 'running' && before.stages.length > 0 ? await deployLogNow($, before).catch(() => null) : null
  let ended: Deploy | null = null

  // Checked and set in one update: the notification and job-watch's state can
  // both report the same end, and the second must find nothing left to end.
  await update($, deploy, current => {
    if (current === null || current.status !== 'running') {
      return current
    }

    const stages = log !== null && before !== null && current.startedAt === before.startedAt ? stagesWith(current.stages, log, current.startedAt, now) : current.stages

    ended = { ...current, status, endedAt: now, stages }

    return ended
  })

  const done = ended as Deploy | null

  if (done === null) {
    return
  }

  const took = durationText(now - done.startedAt)

  if (status === 'completed') {
    const run = log === null ? null : stageRunOf(log, now)

    await $.store.set(HISTORY_KEY, historyWith(await $.store.get(HISTORY_KEY).catch(() => null), now - done.startedAt)).catch(() => undefined)

    if (run !== null) {
      await $.store.set(STAGE_HISTORY_KEY, stageRunsWith(await $.store.get(STAGE_HISTORY_KEY).catch(() => null), [run])).catch(() => undefined)
    }

    $.ui.toast(`Workshop deploy finished in ${took}`)
  } else {
    const stage = done.stages[currentStageOf(done.stages)]

    $.ui.toast(`Workshop deploy failed after ${took}${stage === undefined ? '' : ` (${stageLabelOf(stage.key)})`}`)
  }
}

/** One check: the neighbours' jobs copied when they changed, and the deploy ended, moved on or taken down. */
async function tick($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const current = await read($, deploy)
  const watched = await theirJobs($)
  const lines = jobLinesOf(watched, current?.taskId ?? null)

  // Written only when it differs: job-watch stamps its jobs every few seconds
  // as output flows, and each write here redraws the whole backdrop.
  if (JSON.stringify(lines) !== JSON.stringify(await read($, jobs))) {
    await update($, jobs, () => lines)
  }

  // Let go of a call that has been on show long enough. Where the backdrop is
  // a still its node stays lit until a redraw, and nothing else may cause one.
  const shown = (await read($, calls)).pulse

  if (shown !== null && now - (shown.failedAt ?? shown.at) >= PULSE_HOLD_MS) {
    const waiting = takeUncounted()

    await update($, calls, held => ({
      pulse: held.pulse !== null && held.pulse.at === shown.at ? null : held.pulse,
      tally: tallyWith(held.tally, waiting.turnAt, waiting.counts),
    }))
  }

  if (current === null) {
    return
  }

  if (current.status !== 'running') {
    if (now - (current.endedAt ?? now) > DEPLOY_LINGER_MS) {
      await update($, deploy, held => (held !== null && held.startedAt === current.startedAt ? null : held))
    }

    return
  }

  const ended = current.taskId === null ? null : jobEndOf(watched, current.taskId)

  if (ended !== null) {
    await endDeploy($, ended)
  } else if (isLost(current, now)) {
    await update($, deploy, held => (held !== null && held.startedAt === current.startedAt ? null : held))
  } else {
    if (!(await followDeploy($, current, now))) {
      await redrawIfBehind($, current, now)
    }

    await update($, beat, count => (count + 1) % 1_000_000)
  }
}

/** Follows the task list tools into the mission. */
async function followTasks($: EngineInterface, call: Record<string, unknown> & { tool: string }): Promise<void> {
  const id = await $.session.id()
  const now = await $.clock.now()

  if (call.tool === WRAP_TOOL) {
    await update($, mission, current => applyFinish(current, id, now) ?? current)

    return
  }

  const items = stepInputsOf(call.tool === 'TodoWrite' ? call.todos : call.items)

  if (items !== null) {
    await update($, mission, current => applySteps(current, id, items, now))
  } else if (call.advance === true) {
    await update($, mission, current => applyAdvance(current, id, now) ?? current)
  } else if (Array.isArray(call.done) || typeof call.start === 'number') {
    const done = Array.isArray(call.done) ? call.done.filter((one): one is number => typeof one === 'number') : []
    const start = typeof call.start === 'number' ? call.start : null

    await update($, mission, current => applyMarks(current, id, done, start, now) ?? current)
  }
}

/** Answers report_progress: the mission updated, and the measured pace for the model's next estimate. */
async function answerReport($: EngineInterface, input: Record<string, unknown>): Promise<{ result: string } | { deny: string }> {
  const checked = reportOf(input)

  if ('error' in checked) {
    return { deny: checked.error }
  }

  const id = await $.session.id()
  const now = await $.clock.now()
  const after = await update($, mission, current => applyReport(current, id, checked.report, now))

  return { result: recapOf(after ?? applyReport(null, id, checked.report, now), now) }
}

/**
 * The look, the command, the report tool and the timer. A reload runs it
 * again; each call replaces its last.
 *
 * The theme is asked for before anything else is awaited, so that the call
 * leaves while the rest of the session's start-up is still running: the app
 * draws no backdrop until the theme is set, and a session it brings back
 * after letting it go idle shows bare black until then. The kept choices of
 * scene and HUD are restored right after, well before the app has asked for a
 * first drawing, and a drawing made before them would be redrawn by them.
 */
async function boot($: EngineInterface): Promise<void> {
  if (UNPAINTED !== undefined) {
    $.ui.toast(UNPAINTED)
  }

  // Neither a reload of this mod nor a resumed session keeps the theme.
  const looked = $.theme.set(LOOK).catch(() => undefined)
  const [keptMode, keptScene] = await Promise.all([$.store.get(MODE_KEY).catch(() => null), $.store.get(SCENE_KEY).catch(() => null)])
  const mode = MODES.find(one => one === keptMode)
  const drawing = SCENE_NAMES.find(one => one === keptScene)

  if (mode !== undefined) {
    await update($, hudMode, () => mode)
  }

  if (drawing !== undefined) {
    await update($, scene, () => drawing)
  }

  await looked

  await $.command
    .register({ name: 'hud', description: 'Session HUD in the backdrop: full, compact or off', argumentHint: '[full|compact|off]', immediate: true })
    .catch(() => undefined)
  await $.command
    .register({ name: 'scene', description: 'Backdrop scene: relay or traces', argumentHint: `[${SCENE_NAMES.join('|')}]`, immediate: true })
    .catch(() => undefined)

  // Only where the companion's own report tool is absent: its bridge stands
  // down in sessions the desktop app hosts, and two report tools in a terminal
  // session would split the model's reports between them.
  if ((await $.env.get('CLAUDE_CODE_ENTRYPOINT').catch(() => undefined)) === 'claude-desktop') {
    await $.tool
      .register({ name: 'report_progress', description: REPORT_DESCRIPTION, inputSchema: REPORT_SCHEMA, isDeferred: false })
      .catch(() => undefined)
  }
}

export const register: Register = (on, options) => {
  const deployMinutes = Number(options.deployMinutes ?? 6.5)
  const retraceMs = retraceMsOf(Number(options.retraceSeconds ?? 45))

  on('session.start', async ($, e, next) => {
    // Started before the rest of the chain runs, so the theme is on its way
    // first (see `boot`), and not awaited: the engine holds the person's first
    // prompt until every mod's session.start has returned, one after another.
    // The redraws are set once it is done, for the scene it restored.
    const booted = boot($).catch(() => undefined)
    const started = await next(e)

    void booted.then(() => setRetrace($, retraceMs)).catch(() => undefined)
    void booted.then(() => seedUsage($)).catch(() => undefined)
    $.clock.every(TICK_MS, () => void tick($).catch(() => undefined))
    $.clock.every(USAGE_POLL_MS, () => void readCompanion($).catch(() => undefined))

    return started
  })

  // The engine's own reading of the plan's limits, pushed after each turn and
  // whenever a window moves a whole point.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      await takeUsage($, windowsFromEngine(e.rateLimits, await $.clock.now()), false).catch(() => undefined)
    }

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()

      await update($, turnStartedAt, () => now)
      // A finished mission stays on show until the person asks for something else.
      await update($, mission, current => (current !== null && current.finishedAt !== null ? null : current))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const answered = await next(e)

    if (e.agentId === undefined) {
      const now = await $.clock.now()

      await update($, turnEndedAt, () => now)
      await update($, turnStartedAt, () => null)
    }

    return answered
  })

  on('tool.call', async ($, e, next) => {
    const call = e as unknown as Record<string, unknown> & { tool: string }

    // Answered here whatever else holds: a registered tool no hook answers
    // fails. (The engine's tool-name union is laid at load, before the tool is
    // registered, hence the plain string.) A subagent's report would overwrite
    // the session's mission with a slice of it.
    if (call.tool === REPORT_TOOL) {
      return e.agentId === undefined ? answerReport($, call) : { result: 'Progress is reported by the main session; nothing was recorded.' }
    }

    // A subagent's tools are its own business; the HUD follows the main loop.
    if (e.agentId !== undefined) {
      return next(e)
    }

    // The call as the backdrop shows it: sent before the tool runs, so the
    // pulse leaves as the work starts and not once it is over.
    let fired: Pulse | null = null

    if (!TASK_TOOLS.has(call.tool)) {
      const at = await $.clock.now()
      const channel = channelOf(call.tool)
      const turnAt = await read($, turnStartedAt)
      const last = (await read($, calls)).pulse

      if (last === null || at - last.at >= PULSE_GAP_MS) {
        const sent: Pulse = { channel, at, failedAt: null }
        const waiting = takeUncounted()

        fired = sent
        // The waiting calls first: they are this turn's or an earlier one's, and an earlier turn's are dropped.
        await update($, calls, held => ({ pulse: sent, tally: tallyWith(tallyWith(held.tally, waiting.turnAt, waiting.counts), turnAt, { [channel]: 1 }) }))
      } else {
        uncounted = tallyWith(uncounted, turnAt, { [channel]: 1 })
      }
    }

    // Marks the pulse failed, unless a later call has replaced it meanwhile.
    const failPulse = async () => {
      const sent = fired

      if (sent !== null) {
        const failedAt = await $.clock.now()

        await update($, calls, held => (held.pulse !== null && held.pulse.at === sent.at ? { ...held, pulse: { ...held.pulse, failedAt } } : held))
      }
    }

    const command = (call.tool === 'Bash' || call.tool === 'PowerShell') && typeof call.command === 'string' ? call.command : ''
    const isDeploy = command !== '' && isDeployCommand(command)
    // The deploy's stages, each timed from the deploys before it; followed in its log once one is known.
    let plan: DeployStage[] = []

    if (isDeploy) {
      const startedAt = await $.clock.now()
      const logs = logTargetsOf(command, await $.session.cwd().catch(() => ''))
      const runs = await harvestLogs($, logs).catch(async () => stageRunsOf(await $.store.get(STAGE_HISTORY_KEY).catch(() => null)))

      plan = planOf(runs, expectedMsOf(historyOf(await $.store.get(HISTORY_KEY).catch(() => null)), deployMinutes))

      const expectedMs = planMsOf(plan)

      await update(
        $,
        deploy,
        (): Deploy => ({ taskId: null, startedAt, expectedMs, status: 'running', endedAt: null, stages: logs.length === 0 ? [] : startedPlanOf(plan, startedAt), logs }),
      )
    }

    let ran: Awaited<ReturnType<typeof next>>

    try {
      ran = await next(e)
    } catch (error) {
      await failPulse().catch(() => undefined)

      if (isDeploy) {
        await endDeploy($, 'failed').catch(() => undefined)
      }

      throw error
    }

    if (ran.deny !== undefined || ran.isError === true) {
      await failPulse().catch(() => undefined)
    }

    if (isDeploy) {
      const taskId = (ran.result as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId

      if (ran.deny !== undefined) {
        // Refused before it ran: there was no deploy.
        await update($, deploy, () => null)
      } else if (typeof taskId === 'string') {
        // Backgrounded: it ends when its task notification arrives. Output it
        // does not redirect goes to the task's own file, which is then its log.
        const background = (ran.result as { backgroundOutputPath?: unknown } | undefined)?.backgroundOutputPath
        const output = outputPathOf(ran.text ?? '') ?? (typeof background === 'string' ? background : null)

        await update($, deploy, current => {
          if (current === null || output === null || current.logs.includes(output)) {
            return current === null ? current : { ...current, taskId }
          }

          return { ...current, taskId, logs: [...current.logs, output], stages: current.stages.length > 0 ? current.stages : startedPlanOf(plan, current.startedAt) }
        })
      } else {
        await endDeploy($, ran.isError === true ? 'failed' : 'completed')
      }
    }

    if (ran.deny === undefined && ran.isError !== true && (call.tool === PLAN_TOOL || call.tool === WRAP_TOOL || call.tool === 'TodoWrite')) {
      await followTasks($, call).catch(() => undefined)
    }

    return ran
  })

  // A backgrounded deploy ends as its notification arrives. Only the doors
  // that carry one: queued as it is raised, then delivered into a running
  // turn or sent as a prompt once the session is idle.
  on('session.append', { door: ['queue', 'delivery', 'prompt'] }, async ($, e, next) => {
    if (e.agentId === undefined) {
      const current = await read($, deploy)

      if (current !== null && current.status === 'running' && current.taskId !== null) {
        const ended = parseNotifications(textOf(e.message.content)).find(one => one.taskId === current.taskId)

        if (ended !== undefined) {
          await endDeploy($, ended.status).catch(() => undefined)
        }
      }
    }

    return next(e)
  })

  on('command.run', { command: 'hud' }, async ($, e) => {
    const current = await read($, hudMode)
    const chosen = chosenOf(MODES, current, e.args)

    if (chosen === undefined) {
      return { text: `The HUD is ${current}. Choose full, compact or off.` }
    }

    await update($, hudMode, () => chosen)
    await $.store.set(MODE_KEY, chosen).catch(() => undefined)

    return { text: `The HUD is ${chosen}.` }
  })

  on('command.run', { command: 'scene' }, async ($, e) => {
    const current = await read($, scene)
    const chosen = chosenOf(SCENE_NAMES, current, e.args)

    if (chosen === undefined) {
      return { text: `The scene is ${current}. Choose ${SCENE_NAMES.join(' or ')}.` }
    }

    await update($, scene, () => chosen)
    await $.store.set(SCENE_KEY, chosen).catch(() => undefined)
    // The scenes differ in whether they draw their lines again, and when.
    await setRetrace($, retraceMs).catch(() => undefined)

    return { text: `The scene is ${chosen}.` }
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    // Every mod's hook hears every backdrop; and only the apps draw one.
    if (e.props.plugin !== $.plugin.name || e.props.scene !== SCENE || (e.surface !== 'desktop' && e.surface !== 'mobile')) {
      return next(e)
    }

    const { Svg } = $.ui.resolve(e)
    // `frame` is read for the redraw alone: the timer moves it on while a line is part-drawn.
    const [view, drawing] = await Promise.all([viewOf($), read($, scene), read($, frame)])

    hasBackdrop = true
    deployDrawn = view.deploy?.status === 'running' ? drawnDeployOf(view.deploy, view.now) : null

    return (
      <Svg
        source={backdropOf(sceneOf(drawing, await sceneViewOf($, view, retraceMs)), hudOf(view), FIELD)}
        alt={`Hairline traces on black. ${summaryOf(view)}`}
        isInteractive
      />
    )
  })

  // The same figures beside the spinner, where the eye already is while waiting.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const current = e.surface === 'desktop' ? await missionOf($) : null

    if (current === null || current.finishedAt !== null || current.steps.length === 0) {
      return next(e)
    }

    const now = await $.clock.now()
    const eta = etaOf(current)
    const place = Math.min(current.steps.length, current.steps.filter(step => step.status === 'done').length + 1)
    const left = eta === null ? '' : eta.at > now ? ` · ~${durationText(eta.at - now)} left` : ` · ${durationText(now - eta.at)} over`

    return next({ ...e, props: { ...e.props, suffix: ` · ${place}/${current.steps.length}${left}…` } })
  })

  // A deploy is the one thing worth a row of its own above the prompt: the
  // HUD sits behind whatever pane is open, and this does not.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, deploy)

    if (current === null || e.props.hasSurvey) {
      return next(e)
    }

    // Read for the redraw alone: the timer moves it on while the deploy runs.
    await read($, beat)

    const { Progress, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const took = durationText((current.endedAt ?? now) - current.startedAt)

    if (current.status === 'completed') {
      return <Text dimColor>Workshop deploy finished in {took}</Text>
    }

    if (current.status === 'failed') {
      const stage = current.stages[currentStageOf(current.stages)]

      return (
        <Text color="error">
          Workshop deploy failed after {took}
          {stage === undefined ? '' : ` (${stageLabelOf(stage.key)})`}
        </Text>
      )
    }

    const { label, figure } = deployWordsOf(current, now)

    return <Progress label={label} value={progressOf(current, now).fraction} valueText={figure} />
  })
}
