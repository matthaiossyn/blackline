import type { Deploy, DeployStatus } from '../types'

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
  const timed = history.filter(ms => Number.isFinite(ms) && ms > 0).sort((a, b) => a - b)

  if (timed.length === 0) {
    return Math.round((Number.isFinite(fallbackMinutes) && fallbackMinutes > 0 ? fallbackMinutes : 6.5) * MINUTE)
  }

  const middle = Math.floor(timed.length / 2)

  return Math.round(timed.length % 2 === 1 ? (timed[middle] ?? 0) : ((timed[middle - 1] ?? 0) + (timed[middle] ?? 0)) / 2)
}

/** The timed deploys as the store holds them; anything else there reads as none. */
export function historyOf(stored: unknown): number[] {
  return Array.isArray(stored) ? stored.filter((one): one is number => typeof one === 'number' && Number.isFinite(one) && one > 0) : []
}

/** The history with one more timed deploy, oldest dropped. */
export function historyWith(stored: unknown, ms: number): number[] {
  return [...historyOf(stored), Math.round(ms)].slice(-HISTORY_KEPT)
}

/** How far along a deploy is, 0 to 1: time against the estimate while it runs, 1 once it completed. */
export function fractionOf(deploy: Deploy, now: number): number {
  if (deploy.status === 'completed') {
    return 1
  }

  const until = deploy.endedAt ?? now

  return Math.min(RUNNING_CAP, Math.max(0, (until - deploy.startedAt) / Math.max(1, deploy.expectedMs)))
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
