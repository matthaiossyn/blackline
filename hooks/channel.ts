import type { Calls, Channel, Tally } from '../types'

/**
 * The kind of work a tool call is. The relay scene gives each kind a trace
 * of its own, so the backdrop shows what a turn is doing, not only that it
 * is doing something.
 */

/**
 * How long the latest call stays on show where the backdrop is a still. A
 * still cannot let a lit node fade, so the session drops the pulse after
 * this long, and that redraws the backdrop with the node at rest.
 */
export const PULSE_HOLD_MS = 6_000

/** The channels in the order the scene lays them out, nearest the spark first. */
export const CHANNELS: readonly Channel[] = ['read', 'write', 'exec', 'link', 'agent']

const BY_TOOL: Readonly<Record<string, Channel>> = {
  Read: 'read',
  Grep: 'read',
  Glob: 'read',
  LS: 'read',
  NotebookRead: 'read',
  ToolSearch: 'read',
  BashOutput: 'read',
  TaskOutput: 'read',
  Edit: 'write',
  Write: 'write',
  MultiEdit: 'write',
  NotebookEdit: 'write',
  Bash: 'exec',
  PowerShell: 'exec',
  KillShell: 'exec',
  TaskStop: 'exec',
  Agent: 'agent',
  Task: 'agent',
  Skill: 'agent',
  Workflow: 'agent',
  SendMessage: 'agent',
}

/** A tool's channel. Whatever is not the session's own files, shell or agents reaches outside it: a connector, the web. */
export function channelOf(tool: string): Channel {
  return BY_TOOL[tool] ?? 'link'
}

export type Counts = Readonly<Record<Channel, number>>

const NO_COUNTS: Counts = { read: 0, write: 0, exec: 0, link: 0, agent: 0 }

/** A tally with nothing counted, and the session's calls before it has made one. */
export const NO_TALLY: Tally = { turnAt: null, counts: { ...NO_COUNTS } }
export const NO_CALLS: Calls = { pulse: null, tally: NO_TALLY }

/**
 * `tally` with `more` calls added, made in the turn that started at `turnAt`.
 * Counts are a turn's: calls of a later turn than the tally's start it over,
 * and calls of an earlier one are dropped, being counted late (a call that
 * waited to be counted while the next turn began) and no part of this turn.
 * Adding nothing changes nothing, whatever turn it is said to be of, so a
 * write that has no call to count leaves the last turn's tally on show.
 */
export function tallyWith(tally: Tally, turnAt: number | null, more: Partial<Counts>): Tally {
  const isLate = turnAt !== null && tally.turnAt !== null && turnAt < tally.turnAt

  if (isLate || CHANNELS.every(channel => (more[channel] ?? 0) === 0)) {
    return tally
  }

  const from = tally.turnAt === turnAt ? tally.counts : NO_COUNTS
  const counts = { ...NO_COUNTS }

  for (const channel of CHANNELS) {
    counts[channel] = from[channel] + (more[channel] ?? 0)
  }

  return { turnAt, counts }
}

/**
 * The counts to show: the running turn's own, and between turns the last
 * one's, which stays on show until the next turn starts. A new turn has
 * carried nothing until its first call, whatever the turn before it did.
 */
export function countsFor(tally: Tally, turnStartedAt: number | null): Counts {
  return turnStartedAt === null || tally.turnAt === turnStartedAt ? tally.counts : NO_COUNTS
}
