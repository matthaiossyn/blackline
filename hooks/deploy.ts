import type { Deploy, DeployStage, DeployStageKey, DeployStatus, StageRun } from '../types'

const MINUTE = 60_000

/** Durations of the last successful deploys kept for the estimate: enough to ride out one odd run. */
const HISTORY_KEPT = 7

/**
 * A running deploy never reads past this: the bar reaching 100% is the
 * deploy saying it finished, not the estimate running out.
 */
export const RUNNING_CAP = 0.97

/** A deploy with no word for this many times its estimate is taken as lost (its notification never came). */
const LOST_AFTER = 4

const SCRIPT = String.raw`deploy(?:_fast)?(?:\.previous)?\.ps1`

/**
 * The forms that run the workshop deploy. The script's name alone is not
 * enough: `cat scripts/deploy_fast.ps1`, a grep for it, or the single-deploy
 * guard that lists processes matching it all name the file without deploying.
 */
const RUNS_DEPLOY: readonly RegExp[] = [
  // powershell -File .\scripts\deploy.ps1
  new RegExp(String.raw`\b(?:powershell|pwsh)(?:\.exe)?\b[^|;&\n]*?-File\s+["']?[^\s"'|;&]*${SCRIPT}`, 'i'),
  // the script in command position: at the start, after a separator, or behind the call operator
  new RegExp(String.raw`(?:^|[;&|\n]|&&|\|\|)\s*(?:&\s*)?["']?(?:\.{0,2}[\\/])?(?:[\w.-]+[\\/])*${SCRIPT}`, 'im'),
  /\bnpm(?:\.cmd)?\s+run\s+deploy(?::[\w:-]+)?(?=\s|$)/i,
]

/** Whether a shell command starts a workshop deploy. A build-only run uploads nothing, so it is not one. */
export function isDeployCommand(command: string): boolean {
  return !/-BuildOnly\b/i.test(command) && RUNS_DEPLOY.some(form => form.test(command))
}

/** The estimate for the next deploy: the median of the timed ones, which one slow run cannot drag. */
export function expectedMsOf(history: readonly number[], fallbackMinutes: number): number {
  const timed = medianOf(history.filter(ms => Number.isFinite(ms) && ms > 0))

  return Math.round(timed ?? (Number.isFinite(fallbackMinutes) && fallbackMinutes > 0 ? fallbackMinutes : 6.5) * MINUTE)
}

function medianOf(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  if (sorted.length === 0) {
    return null
  }

  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** The timed deploys as the store holds them; anything else there reads as none. */
export function historyOf(stored: unknown): number[] {
  return Array.isArray(stored) ? stored.filter((one): one is number => typeof one === 'number' && Number.isFinite(one) && one > 0) : []
}

/** The history with one more timed deploy, oldest dropped. */
export function historyWith(stored: unknown, ms: number): number[] {
  return [...historyOf(stored), Math.round(ms)].slice(-HISTORY_KEPT)
}

type StageDef = {
  key: DeployStageKey
  label: string
  /** Seconds it took in a measured deploy: the shares a deploy is split by before any has been timed. */
  usualSec: number
  /** The log line that starts it and the clock that line is stamped on; null for the first, which starts with the script. */
  starts: { line: RegExp; clock: 'deploy' | 'build' } | null
}

/**
 * The workshop deploy's stages, as `scripts/deploy_fast.ps1` announces them.
 * Its own phase lines are stamped `[+Ns]` from its start, the Docker
 * builder's step lines `[build +Ns]` from the builder's start, which is the
 * `starting the builder` phase. The lines between them (npm's, Next's, az's)
 * start nothing: they belong to the stage before them. The usual seconds are
 * the deploy of 2026-11-16 that ran npm ci, 398 s in all.
 */
export const DEPLOY_STAGES: readonly StageDef[] = [
  { key: 'prepare', label: 'Checking settings', usualSec: 6, starts: null },
  { key: 'source', label: 'Staging source', usualSec: 9, starts: { line: /^(?:Building mcp-server tool registry|Staging source into)/, clock: 'deploy' } },
  { key: 'builder', label: 'Syncing build volume', usualSec: 21, starts: { line: /starting the builder\.?$/, clock: 'deploy' } },
  { key: 'deps', label: 'Installing packages', usualSec: 37, starts: { line: /^Installing Linux dependencies/, clock: 'build' } },
  { key: 'next', label: 'Building Next.js', usualSec: 179, starts: { line: /^Building Next\.js/, clock: 'build' } },
  { key: 'package', label: 'Packaging artifact', usualSec: 30, starts: { line: /^Assembling standalone artifact/, clock: 'build' } },
  { key: 'upload', label: 'Uploading to Azure', usualSec: 76, starts: { line: /^Starting deployment/, clock: 'deploy' } },
  { key: 'live', label: 'Going live', usualSec: 40, starts: { line: /^Deployment \S+ completed/, clock: 'deploy' } },
]

export function stageLabelOf(key: DeployStageKey): string {
  return DEPLOY_STAGES.find(stage => stage.key === key)?.label ?? key
}

const DEPLOY_LINE = /^\[\+(\d+)s\]\s+(.*)$/
const BUILD_LINE = /^\[build \+(\d+)s\]\s+(.*)$/
/**
 * The last phase of a deploy. A build-only run never says it: it is no
 * deploy, and its early stages, run back to back on warm caches to measure
 * the build, are far quicker than a deploy's.
 */
const DONE_LINE = /^Fast deploy complete/
const SKIPS_DEPS = /skipping npm ci/
const BUILD_ID = /\bBUILD_ID=([\w-]+)/

/** What a deploy's log says so far. */
export type DeployLog = {
  /** Where each stage the log has reached began, in seconds on the deploy's own clock. */
  startedSec: Partial<Record<DeployStageKey, number>>
  skipped: DeployStageKey[]
  /** When it said it was done, on its clock; null while it runs, and for one that stopped short. */
  doneSec: number | null
  /** The build it ships, once its artifact is zipped. */
  buildId: string | null
}

/** A deploy's log read for its stages, or null for text that holds none of its stamped lines. */
export function deployLogOf(text: string): DeployLog | null {
  const startedSec: Partial<Record<DeployStageKey, number>> = {}
  const skipped: DeployStageKey[] = []
  let doneSec: number | null = null
  let buildId: string | null = null
  let builderAt: number | null = null
  let latest = 0
  let isStamped = false

  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    const own = DEPLOY_LINE.exec(line)
    const built = own === null ? BUILD_LINE.exec(line) : null
    // A builder line counts from the builder's start, which only the phase that started it places on the deploy's clock.
    const sec = own !== null ? Number(own[1]) : built !== null && builderAt !== null ? builderAt + Number(built[1]) : null

    if (sec === null) {
      continue
    }

    const message = (own ?? built)?.[2] ?? ''
    // Never before a line above it: the two clocks start a second or two apart.
    const at = Math.max(latest, sec)
    const clock = own !== null ? 'deploy' : 'build'
    const stage = DEPLOY_STAGES.find(one => one.starts !== null && one.starts.clock === clock && one.starts.line.test(message))

    latest = at
    isStamped = true
    buildId = BUILD_ID.exec(message)?.[1] ?? buildId

    if (clock === 'build' && SKIPS_DEPS.test(message) && !skipped.includes('deps')) {
      skipped.push('deps')
    }

    if (clock === 'deploy' && DONE_LINE.test(message)) {
      doneSec = at
    } else if (stage !== undefined && startedSec[stage.key] === undefined) {
      startedSec[stage.key] = at

      if (stage.key === 'builder') {
        builderAt = at
      }
    }
  }

  return isStamped ? { startedSec: { prepare: 0, ...startedSec }, skipped, doneSec, buildId } : null
}

/** How long each stage of a finished deploy took, or null for one that has not finished or cannot be told apart from another. */
export function stageRunOf(log: DeployLog, at: number): StageRun | null {
  if (log.doneSec === null || log.buildId === null) {
    return null
  }

  const begun = DEPLOY_STAGES.filter(stage => log.startedSec[stage.key] !== undefined)
  const seconds: Partial<Record<DeployStageKey, number>> = {}

  for (const [index, stage] of begun.entries()) {
    const from = log.startedSec[stage.key] ?? 0
    const next = begun[index + 1]
    const to = next === undefined ? log.doneSec : (log.startedSec[next.key] ?? from)

    seconds[stage.key] = Math.max(0, to - from)
  }

  for (const key of log.skipped) {
    seconds[key] ??= 0
  }

  return { id: log.buildId, at, seconds }
}

/** Finished deploys kept for the stage estimates: build-only runs share the build stages, so a few more than the totals. */
const STAGE_RUNS_KEPT = 12

/** The timed runs as the store holds them; anything malformed there is dropped. */
export function stageRunsOf(stored: unknown): StageRun[] {
  if (!Array.isArray(stored)) {
    return []
  }

  return stored.filter((one): one is StageRun => {
    const run = one as Partial<StageRun> | null

    return (
      typeof run?.id === 'string' &&
      typeof run.at === 'number' &&
      typeof run.seconds === 'object' &&
      run.seconds !== null &&
      Object.entries(run.seconds).every(([key, sec]) => DEPLOY_STAGES.some(stage => stage.key === key) && typeof sec === 'number' && Number.isFinite(sec) && sec >= 0)
    )
  })
}

/** The runs with more added, each build once (the one already held stands), newest kept. */
export function stageRunsWith(stored: unknown, added: readonly StageRun[]): StageRun[] {
  const runs = stageRunsOf(stored)

  for (const run of added) {
    if (!runs.some(held => held.id === run.id)) {
      runs.push(run)
    }
  }

  return runs.sort((a, b) => a.at - b.at).slice(-STAGE_RUNS_KEPT)
}

/**
 * The stages of the next deploy, each timed by the median of the runs that
 * had it, which one slow run cannot drag. A stage no run has timed takes its
 * share of `fallbackMs` by the usual seconds. `aheadMs` counts the runs that
 * skipped a stage as 0, so a stage most deploys skip (npm ci, on a cache hit)
 * adds little until a deploy is seen to run it.
 */
export function planOf(runs: readonly StageRun[], fallbackMs: number): DeployStage[] {
  const usualSum = DEPLOY_STAGES.reduce((sum, stage) => sum + stage.usualSec, 0)

  return DEPLOY_STAGES.map(stage => {
    const timed = runs.map(run => run.seconds[stage.key]).filter((sec): sec is number => sec !== undefined)
    const share = Math.round((fallbackMs * stage.usualSec) / usualSum)
    const ran = medianOf(timed.filter(sec => sec > 0))
    const ahead = medianOf(timed)

    return {
      key: stage.key,
      expectedMs: ran === null ? share : Math.round(ran * 1000),
      aheadMs: ahead === null ? share : Math.round(ahead * 1000),
      startedAt: null,
      isSkipped: false,
    }
  })
}

/** What the plan adds up to for a deploy about to start. */
export function planMsOf(plan: readonly DeployStage[]): number {
  return plan.reduce((sum, stage, index) => sum + (index === 0 ? stage.expectedMs : stage.aheadMs), 0)
}

/**
 * The stages with what the log now says, placed on the clock from the
 * deploy's start: the script's own clock starts a second or two after the
 * call, close enough for a bar minutes long. A start once placed is kept.
 */
export function stagesWith(stages: readonly DeployStage[], log: DeployLog, startedAt: number, now: number): DeployStage[] {
  return stages.map(stage => {
    const sec = log.startedSec[stage.key]

    return {
      ...stage,
      startedAt: stage.startedAt ?? (sec === undefined ? null : Math.min(now, startedAt + sec * 1000)),
      isSkipped: stage.isSkipped || log.skipped.includes(stage.key),
    }
  })
}

/** The stage running now: the last the log has reached; -1 before any, and for a deploy timed as a whole. */
export function currentStageOf(stages: readonly DeployStage[]): number {
  for (let index = stages.length - 1; index >= 0; index--) {
    if (stages[index]?.startedAt !== null) {
      return index
    }
  }

  return -1
}

/**
 * What a running stage has to go `into` it: the rest of its usual time, and
 * past that a tenth of it, so the estimate never says a running deploy is
 * due this moment.
 */
function stageLeftOf(stage: DeployStage, into: number): number {
  return Math.max(stage.expectedMs - into, stage.expectedMs / 10)
}

export type DeployProgress = {
  /** 0 to 1: the time spent against the time spent plus the time to go; capped while running. */
  fraction: number
  remainingMs: number
  dueAt: number
  /** The whole span the fraction runs over at its present pace: elapsed plus remaining. */
  spanMs: number
  /** How long the fraction keeps that pace before the estimate is revised: to the running stage's usual end, or to the cap. */
  steadyMs: number
  /** The running stage, or the one it ended in; -1 for a deploy timed as a whole. */
  stage: number
  /** How far the running stage, or the deploy timed as a whole, is past its usual time. */
  overMs: number
}

/**
 * How far along a deploy is. With its stages followed, the time to go is the
 * rest of the running stage's usual time and the usual time of each stage
 * after it; the fraction moves evenly through a stage that keeps to time,
 * jumps ahead when one ends early, and slows in one that runs long. Without
 * them, it is the time spent against the usual time of a whole deploy.
 */
export function progressOf(deploy: Deploy, now: number): DeployProgress {
  const until = deploy.endedAt ?? now
  const elapsed = Math.max(0, until - deploy.startedAt)
  const index = currentStageOf(deploy.stages)
  const stage = deploy.stages[index]

  if (deploy.status === 'completed') {
    return { fraction: 1, remainingMs: 0, dueAt: until, spanMs: Math.max(1, elapsed), steadyMs: 0, stage: index, overMs: 0 }
  }

  if (stage === undefined || stage.startedAt === null) {
    const spanMs = Math.max(1, deploy.expectedMs)

    return {
      fraction: Math.min(RUNNING_CAP, elapsed / spanMs),
      remainingMs: Math.max(0, spanMs - elapsed),
      dueAt: deploy.startedAt + spanMs,
      spanMs,
      steadyMs: Math.max(0, RUNNING_CAP * spanMs - elapsed),
      stage: -1,
      overMs: Math.max(0, elapsed - spanMs),
    }
  }

  const into = Math.max(0, until - stage.startedAt)
  const ahead = deploy.stages.slice(index + 1).reduce((sum, next) => sum + (next.isSkipped ? 0 : next.aheadMs), 0)
  const remainingMs = stageLeftOf(stage, into) + ahead
  const spanMs = Math.max(1, elapsed + remainingMs)

  return {
    fraction: Math.min(RUNNING_CAP, elapsed / spanMs),
    remainingMs,
    dueAt: until + remainingMs,
    spanMs,
    steadyMs: Math.min(Math.max(0, stage.expectedMs - into), Math.max(0, RUNNING_CAP * spanMs - elapsed)),
    stage: index,
    overMs: Math.max(0, into - stage.expectedMs),
  }
}

/** A running deploy as a drawing showed it. */
export type DrawnDeploy = { startedAt: number; percent: number; dueAt: number }

/**
 * How far a still's deploy bar may fall behind before the backdrop is redrawn
 * to move it on: in percent, and in how far its due time has moved. Every
 * redraw blanks the backdrop for a moment, so the bar moves in steps, not
 * every tick; the row above the prompt moves every tick.
 */
const REDRAW_PERCENT = 4
const REDRAW_DUE_MS = 20_000

export function drawnDeployOf(deploy: Deploy, now: number): DrawnDeploy {
  const progress = progressOf(deploy, now)

  return { startedAt: deploy.startedAt, percent: Math.floor(progress.fraction * 100), dueAt: progress.dueAt }
}

/** Whether a drawing of a running deploy is a step behind it: another deploy's, a few percent back, or due at another time. */
export function isDrawnBehind(drawn: DrawnDeploy | null, deploy: Deploy, now: number): boolean {
  const current = drawnDeployOf(deploy, now)

  return (
    drawn === null ||
    drawn.startedAt !== deploy.startedAt ||
    current.percent - drawn.percent >= REDRAW_PERCENT ||
    Math.abs(current.dueAt - drawn.dueAt) >= REDRAW_DUE_MS
  )
}

export type StageSpan = {
  key: DeployStageKey
  /** Its length on the bar: the time it took, is taking and has to go, or is expected to take. */
  ms: number
  /** The share of `ms` that is behind it. */
  filled: number
  state: 'done' | 'running' | 'failed' | 'ahead'
  /** When it ended; null for one that has not, or was skipped without a time of its own. */
  doneAt: number | null
}

/**
 * The deploy's stages laid along its bar. Each finished stage is as long as
 * it took and each to come as long as it usually takes, so the stages behind
 * the running one fill the bar as far as the time spent does: the bar and
 * the percent agree. Empty for a deploy timed as a whole.
 */
export function stageSpansOf(deploy: Deploy, now: number): StageSpan[] {
  const index = currentStageOf(deploy.stages)

  if (index < 0) {
    return []
  }

  const until = deploy.endedAt ?? now
  const startOf = (from: number) => deploy.stages.slice(from).find(stage => stage.startedAt !== null)?.startedAt ?? null

  return deploy.stages.map((stage, at): StageSpan => {
    if (at < index) {
      // Ended where the next stage the log reached began; a stage it never reached was skipped.
      const doneAt = stage.startedAt === null ? null : startOf(at + 1)

      return { key: stage.key, ms: stage.startedAt === null || doneAt === null ? 0 : Math.max(0, doneAt - stage.startedAt), filled: 1, state: 'done', doneAt }
    }

    if (at > index) {
      // A stage the log says will be skipped, or one a finished deploy never had (a run that skips its restart), is behind it already.
      return stage.isSkipped || deploy.status === 'completed'
        ? { key: stage.key, ms: 0, filled: 1, state: 'done', doneAt: null }
        : { key: stage.key, ms: stage.aheadMs, filled: 0, state: 'ahead', doneAt: null }
    }

    const into = Math.max(0, until - (stage.startedAt ?? until))

    if (deploy.status === 'completed') {
      return { key: stage.key, ms: into, filled: 1, state: 'done', doneAt: until }
    }

    const ms = into + stageLeftOf(stage, into)

    return { key: stage.key, ms, filled: ms > 0 ? into / ms : 0, state: deploy.status === 'failed' ? 'failed' : 'running', doneAt: null }
  })
}

export function isLost(deploy: Deploy, now: number): boolean {
  return deploy.status === 'running' && now - deploy.startedAt > deploy.expectedMs * LOST_AFTER
}

/** A row's text, whether its content came as a string or as blocks. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }

  if (!Array.isArray(content)) {
    return ''
  }

  return content.map(block => (typeof (block as { text?: unknown } | null)?.text === 'string' ? (block as { text: string }).text : '')).join('\n')
}

export type TaskNotification = { taskId: string; status: DeployStatus }

const NOTIFICATION_STATUS: Readonly<Record<string, DeployStatus>> = {
  completed: 'completed',
  failed: 'failed',
  killed: 'failed',
  stopped: 'failed',
}

/** The background tasks a row reports ended, as the engine words its task notifications. */
export function parseNotifications(text: string): TaskNotification[] {
  if (!text.includes('<task-notification>')) {
    return []
  }

  const found: TaskNotification[] = []

  for (const block of text.split('<task-notification>').slice(1)) {
    const body = block.split('</task-notification>')[0] ?? ''
    const taskId = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(body)?.[1]
    const status = NOTIFICATION_STATUS[/<status>\s*([a-z_-]+)\s*<\/status>/i.exec(body)?.[1]?.toLowerCase() ?? '']

    if (taskId !== undefined && status !== undefined) {
      found.push({ taskId, status })
    }
  }

  return found
}

/** The output file a backgrounded command's result names, for a deploy whose output is not redirected. */
export function outputPathOf(resultText: string): string | null {
  return /Output is being written to:\s*(.+?\.output)\b/.exec(resultText)?.[1]?.trim() ?? null
}

type Word = { text: string; isLiteral: boolean }
type Piece = ({ kind: 'word' } & Word) | { kind: 'break' } | { kind: 'redirect' } | { kind: 'input' }

/** Characters that end an unquoted word. */
const WORD_BREAK = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '<', '>', '(', ')'])

/**
 * A command as words, command breaks and redirections, as bash and
 * PowerShell agree on them: quotes group, a word holding an expansion (`$`, a
 * backtick, a glob, a leading `~`) is not literal, and a copy to another
 * stream (`2>&1`, `*>&1`) names no file. Backslashes stay as written, as
 * Windows paths need. job-watch reads commands the same way; the two mods
 * load apart, so each has its own reading.
 */
function piecesOf(command: string): Piece[] {
  const pieces: Piece[] = []
  let i = 0

  while (i < command.length) {
    const char = command[i] ?? ''

    if (char === ' ' || char === '\t' || char === '\r') {
      i++
    } else if (char === '\n' || char === ';' || char === '|' || char === '(' || char === ')') {
      pieces.push({ kind: 'break' })
      i++
    } else if (char === '&') {
      // `&>`: both streams, read by the `>` that follows.
      if (command[i + 1] !== '>') {
        pieces.push({ kind: 'break' })
      }

      i += command[i + 1] === '&' ? 2 : 1
    } else if (char === '<') {
      while (command[i] === '<') {
        i++
      }

      pieces.push({ kind: 'input' })
    } else if (char === '>') {
      i += command[i + 1] === '>' || command[i + 1] === '|' ? 2 : 1

      const copy = command[i] === '&' ? /^&[\d-]+/.exec(command.slice(i))?.[0] : undefined

      if (copy !== undefined) {
        i += copy.length
      } else {
        // bash's `>& file` sends both streams to the file.
        i += command[i] === '&' ? 1 : 0
        pieces.push({ kind: 'redirect' })
      }
    } else {
      let text = ''
      let isLiteral = true
      let isBare = true

      while (i < command.length && !WORD_BREAK.has(command[i] ?? '')) {
        const c = command[i] ?? ''

        if (c === "'") {
          const end = command.indexOf("'", i + 1)
          const stop = end < 0 ? command.length : end

          text += command.slice(i + 1, stop)
          i = stop + 1
          isBare = false
        } else if (c === '"') {
          let end = i + 1

          while (end < command.length && command[end] !== '"') {
            end += command[end] === '\\' && command[end + 1] === '"' ? 2 : 1
          }

          const inner = command.slice(i + 1, end)

          isLiteral &&= !/[$`]/.test(inner)
          text += inner.replace(/\\"/g, '"')
          i = end + 1
          isBare = false
        } else {
          isLiteral &&= !(c === '$' || c === '`' || c === '*' || c === '?' || (c === '~' && text === ''))
          text += c
          i++
        }
      }

      // A stream number against its `>` (`2>`, PowerShell's `*>`) is part of the redirection.
      if (!(isBare && command[i] === '>' && /^(?:\d+|\*)$/.test(text))) {
        pieces.push({ kind: 'word', text, isLiteral })
      }
    }
  }

  return pieces
}

/**
 * Where a path a command names lands, absolute with forward slashes, or null
 * when that cannot be told: a home-relative path, a relative one with no
 * known directory, and on Windows a drive-relative one (`D:x`) or one of Git
 * Bash's own mounts (`/tmp`). Git Bash's drive paths (`/d/work`) are the drive's.
 */
function placeOf(path: string, dir: string | null, isWindows: boolean): string | null {
  let slashed = path.replace(/\\/g, '/')

  if (slashed === '' || slashed.startsWith('~')) {
    return null
  }

  if (isWindows) {
    const drive = /^\/([A-Za-z])(?=\/|$)/.exec(slashed)

    if (drive !== null) {
      slashed = `${(drive[1] ?? '').toUpperCase()}:${slashed.slice(2) || '/'}`
    } else if (slashed.startsWith('/') && !slashed.startsWith('//')) {
      return null
    }
  }

  const isAbsolute = isWindows ? /^(?:[A-Za-z]:\/|\/\/)/.test(slashed) : slashed.startsWith('/')

  if (!isAbsolute && (dir === null || (isWindows && /^[A-Za-z]:/.test(slashed)))) {
    return null
  }

  const whole = isAbsolute ? slashed : `${dir}/${slashed}`
  const root = /^(?:[A-Za-z]:\/|\/\/|\/)/.exec(whole)?.[0] ?? ''
  const parts: string[] = []

  for (const part of whole.slice(root.length).split('/')) {
    if (part === '..') {
      parts.pop()
    } else if (part !== '' && part !== '.') {
      parts.push(part)
    }
  }

  return root + parts.join('/')
}

const CD_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location'])
/** Commands that write what is piped to them to the file they name. */
const FILE_WRITERS = new Set(['tee', 'tee-object', 'out-file', 'add-content', 'set-content'])
const PATH_PARAMETERS = new Set(['-filepath', '-path', '-literalpath'])
/** Redirect targets that are no file: the null devices and the terminal. */
const NOT_A_FILE = /^(?:\/dev\/\w+|nul|con)$/i

/**
 * The files a deploy command sends its output to, absolute: the targets of
 * `>`, `>>`, `2>`, `&>`, PowerShell's `*>`, `tee`, and the cmdlets that write
 * the pipeline to a file. Relative paths are read against `cwd` and any `cd`
 * earlier in the command; a target named by an expansion (`$LOG`), or past a
 * `cd` that cannot be followed, is left out.
 */
export function logTargetsOf(command: string, cwd: string): string[] {
  const isWindows = /^(?:[A-Za-z]:|[\\/]{2})/.test(cwd)
  let dir = cwd === '' ? null : placeOf(cwd, null, isWindows)
  const found: string[] = []
  let words: Word[] = []
  let pending: 'redirect' | 'input' | null = null

  const add = (word: Word | undefined) => {
    const path = word === undefined || !word.isLiteral || NOT_A_FILE.test(word.text) ? null : placeOf(word.text, dir, isWindows)

    if (path !== null && !found.includes(path)) {
      found.push(path)
    }
  }

  const endCommand = () => {
    const [name, ...args] = words
    const verb = name?.isLiteral === true ? name.text.toLowerCase() : ''
    const loose = args.filter((arg, index) => !arg.text.startsWith('-') && (verb === 'tee' || !(args[index - 1]?.text.startsWith('-') ?? false)))

    if (CD_COMMANDS.has(verb)) {
      const target = args.find(arg => !arg.text.startsWith('-'))

      // A bare `cd` goes home and `cd -` back: neither is known here.
      dir = target === undefined || !target.isLiteral ? null : placeOf(target.text, dir, isWindows)
    } else if (verb === 'tee') {
      loose.forEach(add)
    } else if (FILE_WRITERS.has(verb)) {
      const named = args.findIndex(arg => PATH_PARAMETERS.has(arg.text.toLowerCase()))

      add(named >= 0 ? args[named + 1] : loose[0])
    }

    words = []
  }

  for (const piece of piecesOf(command)) {
    if (piece.kind === 'word') {
      if (pending === 'redirect') {
        add(piece)
      } else if (pending === null) {
        words.push(piece)
      }

      pending = null
    } else if (piece.kind === 'break') {
      pending = null
      endCommand()
    } else {
      pending = piece.kind
    }
  }

  endCommand()

  return found
}
