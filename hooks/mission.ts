import type { Mission, Step, StepStatus } from '../types'

/** Past this many steps a list is the model's scratchpad, not a plan the HUD could show. */
export const MAX_STEPS = 40
const MAX_TITLE = 160
const MAX_TEXT = 200
/** Ten days: an ETA past that is a typo, not an estimate. */
const MAX_ETA_MINUTES = 14_400
const MINUTE = 60_000

export type StepInput = { title: string; status: StepStatus }

export type Report = {
  goal: string
  now: string
  etaMinutes: number | null
  finished: boolean
}

/** The schema the model reads; the handler checks the same rules again, since a schema is advice to the model. */
export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    goal: { type: 'string', description: 'The feature or task this session is delivering, in one line.' },
    now: { type: 'string', description: 'What you are doing right now, in one line.' },
    eta_minutes: {
      type: 'number',
      description:
        'Minutes from now until the goal is complete. Base it on the measured pace this tool returns; your tool calls take seconds, so estimate in your own time, not a human developer’s, with no padding.',
    },
    finished: { type: 'boolean', description: 'true once the goal is complete.' },
  },
  required: ['goal', 'now'],
} as const

export const REPORT_DESCRIPTION =
  'Report this session’s goal, current focus and ETA to the progress display in the Claude desktop app, where the user follows the work. ' +
  'The steps are read from your task list, so send only the goal, what you are on now, and eta_minutes. ' +
  'Call it when you start a task of three or more steps or more than a few minutes, when your focus or estimate changes, ' +
  'and once more with finished: true when the goal is done. The answer recaps the measured pace: use it to revise eta_minutes.'

const STATUS_ALIASES: Readonly<Record<string, StepStatus>> = {
  pending: 'pending',
  active: 'active',
  in_progress: 'active',
  done: 'done',
  completed: 'done',
}

function line(value: unknown, max: number): string {
  if (typeof value !== 'string') {
    return ''
  }

  const text = value.replace(/\s+/g, ' ').trim()

  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Steps are matched across rewrites by this: a step retitled only in case or spacing keeps its timings. */
function keyOf(title: string): string {
  return title.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * A task list as the tools send it (`{ content, status }` rows), checked. Null
 * when it is no list; rows with no title or an unknown status are dropped
 * rather than failing the list, since the list is the app's and not ours to refuse.
 */
export function stepInputsOf(items: unknown): StepInput[] | null {
  if (!Array.isArray(items)) {
    return null
  }

  const steps: StepInput[] = []

  for (const raw of items.slice(0, MAX_STEPS)) {
    const item = (raw ?? {}) as Record<string, unknown>
    const title = line(item.content ?? item.title, MAX_TITLE)
    const status = typeof item.status === 'string' ? STATUS_ALIASES[item.status] : undefined

    if (title !== '' && status !== undefined) {
      steps.push({ title, status })
    }
  }

  return steps
}

/** A report_progress call's input, checked; the error names what the model must fix. */
export function reportOf(input: Record<string, unknown>): { report: Report } | { error: string } {
  const goal = line(input.goal, MAX_TEXT)
  const now = line(input.now, MAX_TEXT)

  if (goal === '' || now === '') {
    return { error: 'report_progress needs `goal` and `now`, each a non-empty line.' }
  }

  let etaMinutes: number | null = null

  if (input.eta_minutes !== undefined && input.eta_minutes !== null) {
    const eta = Number(input.eta_minutes)

    if (!Number.isFinite(eta) || eta < 0 || eta > MAX_ETA_MINUTES) {
      return { error: `\`eta_minutes\` must be a number of minutes between 0 and ${MAX_ETA_MINUTES}.` }
    }

    etaMinutes = eta
  }

  return { report: { goal, now, etaMinutes, finished: input.finished === true } }
}

function fresh(sessionId: string, now: number): Mission {
  return { sessionId, goal: '', now: '', steps: [], startedAt: now, etaAt: null, finishedAt: null }
}

/** One step moved to `status`, its times kept or stamped: first seen active, first seen done. */
function stepAt(previous: Step | undefined, input: StepInput, now: number): Step {
  const startedAt = previous?.startedAt ?? (input.status === 'active' ? now : null)
  const doneAt = input.status === 'done' ? (previous?.doneAt ?? now) : null

  return { title: input.title, status: input.status, startedAt, doneAt }
}

/**
 * Finished exactly while every step is done: a list ticked off to the end
 * ends the mission, and a step reopened or added resumes it. The stated ETA
 * goes with the finish, since a countdown beside "done" reads as unfinished.
 */
function settled(mission: Mission, now: number): Mission {
  const isDone = mission.steps.length > 0 && mission.steps.every(step => step.status === 'done')

  return { ...mission, finishedAt: isDone ? (mission.finishedAt ?? now) : null, etaAt: isDone ? null : mission.etaAt }
}

/**
 * The whole task list, as update_plan and TodoWrite send it every time. A
 * list that shares no title with the one before it is new work: it starts a
 * fresh mission, so the pace of the last task never prices the next one.
 */
export function applySteps(mission: Mission | null, sessionId: string, incoming: readonly StepInput[], now: number): Mission {
  const keys = new Set(incoming.map(step => keyOf(step.title)))
  const isNewWork =
    mission === null ||
    mission.sessionId !== sessionId ||
    (mission.finishedAt !== null && incoming.some(step => step.status !== 'done')) ||
    (mission.steps.length > 0 && !mission.steps.some(step => keys.has(keyOf(step.title))))
  const base = isNewWork ? fresh(sessionId, now) : mission
  const byTitle = new Map(base.steps.map(step => [keyOf(step.title), step]))
  const steps = incoming.slice(0, MAX_STEPS).map(input => stepAt(byTitle.get(keyOf(input.title)), input, now))

  return settled({ ...base, steps }, now)
}

function withSteps(mission: Mission, statusAt: (step: Step, index: number) => StepStatus, now: number): Mission {
  const steps = mission.steps.map((step, index) => stepAt(step, { title: step.title, status: statusAt(step, index) }, now))

  return settled({ ...mission, steps }, now)
}

/** update_plan's `advance`: the active step is done and the next pending one starts. Null when there is no list to move. */
export function applyAdvance(mission: Mission | null, sessionId: string, now: number): Mission | null {
  if (mission === null || mission.sessionId !== sessionId || mission.steps.length === 0) {
    return null
  }

  const next = mission.steps.findIndex(step => step.status === 'pending')

  return withSteps(mission, (step, index) => (step.status === 'active' ? 'done' : index === next ? 'active' : step.status), now)
}

/** update_plan's out-of-order form: `done` and `start` name steps by their 1-based place in the list. */
export function applyMarks(
  mission: Mission | null,
  sessionId: string,
  done: readonly number[],
  start: number | null,
  now: number,
): Mission | null {
  if (mission === null || mission.sessionId !== sessionId || mission.steps.length === 0) {
    return null
  }

  return withSteps(mission, (step, index) => (done.includes(index + 1) ? 'done' : index + 1 === start ? 'active' : step.status), now)
}

/** The turn's wrap-up checks the list off: every step done, the mission finished. */
export function applyFinish(mission: Mission | null, sessionId: string, now: number): Mission | null {
  if (mission === null || mission.sessionId !== sessionId) {
    return null
  }

  return mission.steps.length === 0 ? { ...mission, etaAt: null, finishedAt: mission.finishedAt ?? now } : withSteps(mission, () => 'done', now)
}

export function applyReport(mission: Mission | null, sessionId: string, report: Report, now: number): Mission {
  const isOther = mission === null || mission.sessionId !== sessionId
  // A different goal is new work only once the last one was finished or had a
  // goal of its own: a list that arrived before its first report keeps its steps.
  const isNewWork = !isOther && mission.goal !== '' && keyOf(mission.goal) !== keyOf(report.goal) && mission.finishedAt !== null
  const base = isOther || isNewWork ? fresh(sessionId, now) : mission
  const next: Mission = {
    ...base,
    goal: report.goal,
    now: report.now,
    // An ETA left out keeps the last one: it is still the model's latest word.
    etaAt: report.etaMinutes !== null ? now + Math.round(report.etaMinutes * MINUTE) : base.etaAt,
  }

  if (!report.finished) {
    return settled(next, now)
  }

  // Finished means finished: a step left open would read "5/7" beside "done".
  const steps = next.steps.map(step => stepAt(step, { title: step.title, status: 'done' }, now))

  return { ...next, steps, etaAt: null, finishedAt: base.finishedAt ?? now }
}

export type Pace = {
  done: number
  total: number
  /** Each finished step's duration, in the order they finished. */
  took: { title: string; ms: number }[]
  avgMs: number | null
  /** Remaining work at the measured pace: pending steps at the average, active ones at what is left of it. */
  paceMs: number | null
  elapsedMs: number
}

/**
 * How long each finished step took, in the order they finished. A step ran
 * from when it was first seen active, else from when the step before it
 * finished, else from the mission's start: a step marked done without ever
 * being marked active still took time.
 */
export function durationsOf(mission: Mission): Map<Step, number> {
  const finished = mission.steps
    .filter((step): step is Step & { doneAt: number } => step.status === 'done' && step.doneAt !== null)
    .sort((a, b) => a.doneAt - b.doneAt)
  const took = new Map<Step, number>()
  let previousDoneAt = mission.startedAt

  for (const step of finished) {
    took.set(step, Math.max(0, step.doneAt - (step.startedAt ?? previousDoneAt)))
    previousDoneAt = step.doneAt
  }

  return took
}

/** How fast the mission is going, from the durations of its finished steps. */
export function paceOf(mission: Mission, now: number): Pace {
  const took = [...durationsOf(mission)].map(([step, ms]) => ({ title: step.title, ms }))
  const avgMs = took.length === 0 ? null : took.reduce((sum, one) => sum + one.ms, 0) / took.length
  let paceMs: number | null = null

  if (avgMs !== null) {
    paceMs = 0

    for (const step of mission.steps) {
      if (step.status === 'pending') {
        paceMs += avgMs
      } else if (step.status === 'active') {
        paceMs += Math.max(0, avgMs - (now - (step.startedAt ?? now)))
      }
    }
  }

  return {
    done: mission.steps.filter(step => step.status === 'done').length,
    total: mission.steps.length,
    took,
    avgMs,
    paceMs,
    elapsedMs: Math.max(0, (mission.finishedAt ?? now) - mission.startedAt),
  }
}

export type Eta = {
  at: number
  /** `stated` is the model's own word; `pace` is worked out from how long the finished steps took. */
  kind: 'stated' | 'pace'
}

/**
 * When the mission should be complete. The pace figure is taken as of the
 * last step change, not as of now: read at each redraw it slid later every
 * time anything redrew, and the countdown jumped. Anchored, it moves only
 * when a step does, and a step running past the average shows as overrun.
 */
export function etaOf(mission: Mission): Eta | null {
  if (mission.finishedAt !== null) {
    return null
  }

  if (mission.etaAt !== null) {
    return { at: mission.etaAt, kind: 'stated' }
  }

  const anchor = mission.steps.reduce((latest, step) => Math.max(latest, step.startedAt ?? 0, step.doneAt ?? 0), mission.startedAt)
  const paceMs = paceOf(mission, anchor).paceMs

  return paceMs === null ? null : { at: anchor + Math.round(paceMs), kind: 'pace' }
}

/** A duration as a row shows it: `42s`, `14m`, `1h05m`. */
export function durationText(ms: number): string {
  const seconds = Math.round(Math.max(0, ms) / 1000)

  if (seconds < 60) {
    return `${seconds}s`
  }

  const minutes = Math.round(seconds / 60)

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * What report_progress answers: the measured pace, so the model's next ETA
 * stands on how long the finished steps actually took rather than on a guess.
 */
export function recapOf(mission: Mission, now: number): string {
  const pace = paceOf(mission, now)

  if (mission.finishedAt !== null) {
    return `Recorded as finished: ${pace.done} step${pace.done === 1 ? '' : 's'} in ${durationText(pace.elapsedMs)}.`
  }

  const parts: string[] = []

  if (pace.total === 0) {
    parts.push(`Recorded. No steps yet (${durationText(pace.elapsedMs)} in): keep a task list so progress can be measured.`)
  } else {
    const timing = pace.avgMs === null ? '' : ` (avg ${durationText(pace.avgMs)} per step)`

    parts.push(`Recorded. ${pace.done} of ${pace.total} steps done in ${durationText(pace.elapsedMs)}${timing}.`)
  }

  const etaMs = mission.etaAt === null ? null : mission.etaAt - now

  parts.push(etaMs === null ? 'No ETA yet: include eta_minutes in the next call.' : `Your ETA: ${durationText(etaMs)}.`)

  if (pace.paceMs !== null) {
    parts.push(`Measured pace suggests ${durationText(pace.paceMs)}.`)

    // Two finished steps make a pace worth trusting; one is an anecdote.
    const ratio = etaMs !== null && pace.took.length >= 2 && pace.paceMs > 0 ? etaMs / pace.paceMs : null

    if (ratio !== null && (ratio > 1.5 || ratio < 0.5)) {
      parts.push(
        `Your ETA is ${ratio.toFixed(1)}x the measured pace: unless a remaining step is known to differ ` +
          `(a suite, build or deploy you have timed), use about ${durationText(pace.paceMs)} and name the step behind anything else.`,
      )
    }
  }

  return parts.join(' ')
}
