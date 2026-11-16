import type { JobLine, Mission, Step, StepStatus } from '../types'

/**
 * What the mods beside this one know. job-watch keeps the session's
 * background jobs and companion-bridge the plan it reports to Claude
 * Companion; both hold them in session state, which any mod may read. Neither
 * is required: each value is read as unknown data and checked here, so a
 * missing mod, or one whose state changed shape, reads as nothing.
 */

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function time(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** job-watch's running jobs as the HUD lists them, without `skipId` (the deploy, which has a row of its own). */
export function jobLinesOf(value: unknown, skipId: string | null): JobLine[] {
  if (!Array.isArray(value)) {
    return []
  }

  const lines: JobLine[] = []

  for (const raw of value) {
    const job = record(raw)
    const startedAt = time(job?.startedAt)

    if (job === null || job.status !== 'running' || typeof job.id !== 'string' || typeof job.label !== 'string' || startedAt === null || job.id === skipId) {
      continue
    }

    lines.push({ id: job.id, label: job.label, startedAt, etaMs: time(job.etaMs) })
  }

  return lines
}

/** How job-watch says the job `id` ended, or null while it runs or is not listed. */
export function jobEndOf(value: unknown, id: string): 'completed' | 'failed' | null {
  const job = Array.isArray(value) ? value.map(record).find(one => one?.id === id) : undefined

  if (job === undefined || job === null || job.status === 'running') {
    return null
  }

  return job.status === 'completed' ? 'completed' : 'failed'
}

const STATUSES: readonly StepStatus[] = ['pending', 'active', 'done']

/** companion-bridge's plan for this session, in this mod's own shape; null when it holds none for it. */
export function companionMissionOf(value: unknown, sessionId: string): Mission | null {
  const plan = record(value)
  const startedAt = time(plan?.startedAt)

  if (plan === null || plan.sessionId !== sessionId || startedAt === null || !Array.isArray(plan.steps)) {
    return null
  }

  const steps: Step[] = []

  for (const raw of plan.steps) {
    const step = record(raw)
    const status = STATUSES.find(one => one === step?.status)

    if (step !== null && typeof step.title === 'string' && status !== undefined) {
      steps.push({ title: step.title, status, startedAt: time(step.startedAt), doneAt: time(step.doneAt) })
    }
  }

  return {
    sessionId,
    goal: typeof plan.goal === 'string' ? plan.goal : '',
    now: typeof plan.now === 'string' ? plan.now : '',
    steps,
    startedAt,
    etaAt: time(plan.etaAt),
    finishedAt: time(plan.finishedAt),
  }
}

/**
 * The mission the HUD draws. This mod's own comes first: it follows the task
 * list the desktop app keeps. The companion's fills in what it lacks, the goal
 * and the stated ETA, which reach the bridge through its own report tool.
 */
export function missionWith(own: Mission | null, companion: Mission | null): Mission | null {
  if (own === null || companion === null) {
    return own ?? companion
  }

  return {
    ...own,
    goal: own.goal !== '' ? own.goal : companion.goal,
    etaAt: own.etaAt ?? (own.finishedAt === null && companion.finishedAt === null ? companion.etaAt : null),
  }
}
