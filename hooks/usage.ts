import type { Usage, UsageWindow } from '../types'

/**
 * The plan's usage limits for the HUD, from two places. The engine pushes the
 * 5-hour and weekly windows after every turn and whenever one moves a whole
 * point (`session.measure`), which is fresh but has no model's own weekly
 * limit. Claude Companion (D:\claude-companion) polls the account's usage
 * once for the whole machine and answers it on its loopback port
 * (`GET /usage`), Fable's weekly limit included. Both are kept, the newer
 * reading of each window winning: a session never fetches the usage endpoint
 * itself, which rate-limits, and every open session would be one more poller.
 */

export const NO_USAGE: Usage = { windows: [] }

/** The Companion's port when neither the environment nor its config names one: its own default. */
export const COMPANION_PORT = 4517

/** The engine's windows by kind, in the words the Companion's panel uses. A gateway's spend limit is not the plan's. */
const ENGINE_LABELS: Readonly<Record<string, string>> = { five_hour: '5-hour', seven_day: 'Weekly' }

/** The order the HUD lists windows in: the panel's, model windows after the account's own by name. */
const ORDER = ['five_hour', 'seven_day']

/**
 * The port as the Companion itself resolves it (its paths.port()): the
 * environment first, where a machine can pin it, then the port it last bound
 * and wrote to its config.json, then its default. A config saved with a
 * byte-order mark parses too; the Companion's own hook copes with one.
 */
export function companionPortOf(pinned: string | undefined, configJson: string | null): number {
  const fromEnv = Number.parseInt(pinned ?? '', 10)

  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return fromEnv
  }

  try {
    const port = Number((JSON.parse((configJson ?? '').replace(/^\uFEFF/, '')) as { port?: unknown }).port)

    return Number.isInteger(port) && port > 0 ? port : COMPANION_PORT
  } catch {
    return COMPANION_PORT
  }
}

function timeOf(iso: unknown): number | null {
  const at = typeof iso === 'string' ? Date.parse(iso) : Number.NaN

  return Number.isFinite(at) ? at : null
}

function percentOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null
}

/** The engine's rate-limit windows as of `at`, the plan's alone. */
export function windowsFromEngine(rateLimits: readonly { kind: string; percentUsed: number; resetsAt?: string }[], at: number): UsageWindow[] {
  return rateLimits.flatMap(limit => {
    const label = ENGINE_LABELS[limit.kind]
    const percent = percentOf(limit.percentUsed)

    return label === undefined || percent === null ? [] : [{ key: limit.kind, label, percent, resetsAt: timeOf(limit.resetsAt), at }]
  })
}

/**
 * The Companion's answer to `GET /usage`, checked: its windows as of when it
 * fetched them, or null for anything else (an older Companion without the
 * route answers 404, and one with the bars switched off has no fetch time).
 */
export function windowsFromCompanion(answer: unknown): UsageWindow[] | null {
  const body = answer as { ok?: unknown; windows?: unknown; fetchedAt?: unknown } | null

  if (body === null || typeof body !== 'object' || body.ok !== true || !Array.isArray(body.windows) || typeof body.fetchedAt !== 'number') {
    return null
  }

  const at = body.fetchedAt

  return body.windows.flatMap((one: unknown) => {
    const window = one as { key?: unknown; label?: unknown; percent?: unknown; resetsAt?: unknown } | null
    const percent = percentOf(window?.percent)

    return window === null || typeof window.key !== 'string' || typeof window.label !== 'string' || window.key === '' || percent === null
      ? []
      : [{ key: window.key, label: window.label, percent, resetsAt: timeOf(window.resetsAt), at }]
  })
}

function rankOf(window: UsageWindow): string {
  const place = ORDER.indexOf(window.key)

  return place === -1 ? `9${window.label.toLowerCase()}` : String(place)
}

/**
 * `held` with a reading from one source laid over it: each window replaced
 * where the reading is at least as new. A Companion reading is the whole
 * account, so a model window it no longer lists is gone; the engine never
 * lists model windows, so its readings leave them be.
 */
export function usageWith(held: Usage, incoming: readonly UsageWindow[], isWholeAccount: boolean): Usage {
  const byKey = new Map(held.windows.filter(window => !(isWholeAccount && window.key.startsWith('model:') && !incoming.some(one => one.key === window.key))).map(window => [window.key, window]))

  for (const window of incoming) {
    const current = byKey.get(window.key)

    if (current === undefined || window.at >= current.at) {
      byKey.set(window.key, window)
    }
  }

  return { windows: [...byKey.values()].sort((a, b) => rankOf(a).localeCompare(rankOf(b))) }
}

/**
 * What a drawing of `usage` shows: each window's words, whole percent and
 * reset to the minute. Every write the backdrop reads redraws it, and a
 * redraw blinks the linework, so a reading that changes none of this is
 * not written.
 */
export function drawnOf(usage: Usage): string {
  return usage.windows.map(window => `${window.key}|${window.label}|${Math.round(window.percent)}|${window.resetsAt === null ? '' : Math.floor(window.resetsAt / 60_000)}`).join(';')
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/**
 * When a window starts over, as a time that stays true while a still stands:
 * the time of day when it is today, the weekday and time within a week, the
 * date beyond. A countdown would freeze at the last redraw and read wrong.
 */
export function resetTextOf(resetsAt: number, now: number): string {
  const when = new Date(resetsAt)
  const today = new Date(now)
  const clock = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`

  if (when.toDateString() === today.toDateString()) {
    return clock
  }

  return resetsAt - now < 6 * 86_400_000 ? `${DAYS[when.getDay()]} ${clock}` : `${when.getDate()}/${when.getMonth() + 1} ${clock}`
}
