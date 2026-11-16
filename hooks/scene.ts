import type { Pulse, SceneName } from '../types'
import type { Counts } from './channel'
import { relay, retraceWindowsOf } from './scene-relay'
import { traces } from './scene-traces'

export { FIELD } from './linework'
export { RETRACE_STEP_MS } from './scene-relay'

/** What a scene is told about the session, for one moment. Each scene draws what it cares for and ignores the rest. */
export type SceneView = {
  now: number
  /** Whether a turn is running. */
  isWorking: boolean
  turnStartedAt: number | null
  turnEndedAt: number | null
  /** The latest tool call of the main loop. */
  pulse: Pulse | null
  /** How many calls each lane has carried in the turn on show: the running one, or the last. */
  tally: Counts
  /** When a step of the task list last finished. */
  stepDoneAt: number | null
  /** How often a scene that draws its lines again does so, in milliseconds; 0 for never. */
  retraceMs: number
}

/** A scene: the style rules and marks of the linework behind the conversation, on the shared field. */
export type Scene = (view: SceneView) => { style: string; marks: string }

/** The scenes by name, the default first. */
export const SCENE_NAMES: readonly SceneName[] = ['relay', 'traces']

const SCENES: Readonly<Record<SceneName, Scene>> = { relay, traces }

export function sceneOf(name: SceneName, view: SceneView): { style: string; marks: string } {
  return SCENES[name](view)
}

/** The fewest seconds between two drawings of a scene's lines: a cycle must hold both halves of the drawing with rest between. */
const LEAST_RETRACE_S = 20

/** The cycle a setting of `seconds` asks for, in milliseconds: 0, or anything that is not a number above it, for never. */
export function retraceMsOf(seconds: number): number {
  return seconds > 0 ? Math.max(LEAST_RETRACE_S, seconds) * 1000 : 0
}

/**
 * How long from `now` until the scene next has a line part-drawn: 0 while it
 * has one, null when it never does. A still cannot move a line along, so the
 * session redraws it through those stretches and at no other time.
 */
export function retraceWaitOf(name: SceneName, now: number, retraceMs: number): number | null {
  const windows = name === 'relay' ? retraceWindowsOf(retraceMs) : []
  const into = retraceMs > 0 ? now % retraceMs : 0
  let wait: number | null = null

  for (const [from, to] of windows) {
    if (into >= from && into < to) {
      return 0
    }

    const until = (from - into + retraceMs) % retraceMs

    wait = wait === null ? until : Math.min(wait, until)
  }

  return wait
}
