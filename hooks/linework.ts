/**
 * What every scene is drawn with: the field it is drawn on, traces routed the
 * way a circuit board's are, and the clock that keeps a loop where it was
 * across a redraw.
 */

/**
 * The scenes' own coordinate space. It is cropped to fill any window, so
 * nothing drawn on it may matter at an exact place on screen.
 */
export const FIELD = { width: 1600, height: 1000 } as const

export type Point = readonly [number, number]

export type Heading = 'E' | 'W' | 'N' | 'S' | 'NE' | 'NW' | 'SE' | 'SW'

const DIAGONAL = Math.SQRT1_2

const UNIT: Readonly<Record<Heading, Point>> = {
  E: [1, 0],
  W: [-1, 0],
  N: [0, -1],
  S: [0, 1],
  NE: [DIAGONAL, -DIAGONAL],
  NW: [-DIAGONAL, -DIAGONAL],
  SE: [DIAGONAL, DIAGONAL],
  SW: [-DIAGONAL, DIAGONAL],
}

export type Walk = readonly (readonly [Heading, number])[]

/** A bus: one centerline walked from `from` by headings and lengths, drawn as `lines` parallel traces `gap` apart. */
export type Bus = {
  from: Point
  walk: Walk
  lines: number
  gap: number
  /** Whether each trace ends in a pad; a bus that leaves the field ends at the edge instead. */
  hasPads: boolean
}

export type Trace = { d: string; length: number; end: Point; hasPad: boolean; points: readonly Point[] }

export function round(value: number): number {
  return Math.round(value * 10) / 10
}

/** The points a walk visits from `from`. Turns are by 45 degrees only, as routed traces turn. */
export function walked(from: Point, walk: Walk): Point[] {
  const points: Point[] = [from]
  let [x, y] = from

  for (const [heading, length] of walk) {
    const [dx, dy] = UNIT[heading]

    x += dx * length
    y += dy * length
    points.push([x, y])
  }

  return points
}

function direction(a: Point, b: Point): Point {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1

  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
}

/**
 * The polyline `distance` to the left of `points`. A corner moves along the
 * sum of its two segments' normals, scaled so both segments stay exactly
 * `distance` away: that keeps a bus's traces parallel through every turn.
 */
function offset(points: readonly Point[], distance: number): Point[] {
  return points.map((point, index) => {
    const before = points[index - 1]
    const after = points[index + 1]
    const into = before === undefined ? null : direction(before, point)
    const out = after === undefined ? null : direction(point, after)
    const a = into ?? out ?? [1, 0]
    const b = out ?? into ?? [1, 0]
    const normalA: Point = [a[1], -a[0]]
    const normalB: Point = [b[1], -b[0]]
    const scale = distance / (1 + normalA[0] * normalB[0] + normalA[1] * normalB[1])

    return [point[0] + (normalA[0] + normalB[0]) * scale, point[1] + (normalA[1] + normalB[1]) * scale]
  })
}

function lengthOf(points: readonly Point[]): number {
  return points.slice(1).reduce((sum, point, index) => {
    const from = points[index] ?? point

    return sum + Math.hypot(point[0] - from[0], point[1] - from[1])
  }, 0)
}

function pathOf(points: readonly Point[]): string {
  return points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${round(x)} ${round(y)}`).join('')
}

/** One trace through `points`: its path data, how long it is and where it ends. */
export function traceOf(points: readonly Point[], hasPad: boolean): Trace {
  return {
    d: pathOf(points),
    length: lengthOf(points),
    end: points.at(-1) ?? [0, 0],
    hasPad,
    points,
  }
}

/**
 * The path data of `trace` between `from` and `to` units along it, or none
 * when that is no length at all. It is how a still shows a line part-drawn:
 * a still cannot animate a dash along the trace, so it is handed the part.
 */
export function stretchOf(trace: Trace, from: number, to: number): string {
  const points: Point[] = []
  let walkedSoFar = 0

  for (let index = 1; index < trace.points.length; index++) {
    const a = trace.points[index - 1]
    const b = trace.points[index]

    if (a === undefined || b === undefined) {
      continue
    }

    const span = Math.hypot(b[0] - a[0], b[1] - a[1])
    const first = Math.max(from, walkedSoFar)
    const last = Math.min(to, walkedSoFar + span)

    if (span > 0 && last > first) {
      const at = (distance: number): Point => {
        const along = (distance - walkedSoFar) / span

        return [a[0] + (b[0] - a[0]) * along, a[1] + (b[1] - a[1]) * along]
      }

      if (points.length === 0) {
        points.push(at(first))
      }

      points.push(at(last))
    }

    walkedSoFar += span
  }

  return points.length < 2 ? '' : pathOf(points)
}

/** A bus's traces, side by side about its centerline. */
export function tracesOf(bus: Bus): Trace[] {
  const center = walked(bus.from, bus.walk)

  return Array.from({ length: bus.lines }, (_, line) => traceOf(offset(center, (line - (bus.lines - 1) / 2) * bus.gap), bus.hasPads))
}

/**
 * The two classes a drawing sorts its moving marks by. The desktop app draws
 * a backdrop as a still when it runs without GPU compositing or with motion
 * turned down: it switches every animation in the drawing off, and what is
 * left on screen is each mark's resting state. For a countdown that is a
 * wrong number, and for a pulse a streak stuck at its start. So a mark that
 * only makes sense moving goes in `live`, hidden until an animation shows it,
 * and what stands in for it in a still goes in `still`, shown until an
 * animation hides it.
 *
 * Where animations run, the swap is over before the first frame: it is set
 * further back than its own length, so it has ended the moment the drawing
 * appears. A swap that began with the drawing left its first frame on the
 * still layer, and every redraw (each tool call, each step of a line drawn
 * again) flashed the still for a frame: the clock read as a time of day in
 * place of its countdown, and the latest call's lane was lit whole while the
 * animated lane was still growing back.
 */
export const MOTION =
  `.m-live{visibility:hidden;animation:m-show 1ms linear -1s both}.m-still{animation:m-hide 1ms linear -1s both}` +
  `@keyframes m-show{to{visibility:visible}}@keyframes m-hide{to{visibility:hidden}}` +
  `@media (prefers-reduced-motion:reduce){.m-live,.m-still{animation:none}}`

/** Marks that show only where the drawing is animated. */
export function live(marks: string): string {
  return marks === '' ? '' : `<g class="m-live">${marks}</g>`
}

/** Marks that show only where the drawing is a still. */
export function still(marks: string): string {
  return marks === '' ? '' : `<g class="m-still">${marks}</g>`
}

/**
 * A negative delay that puts a looping animation where the clock says it
 * should be. The backdrop is redrawn whenever what it shows changes, and an
 * animation that started over at each redraw would snap every signal back to
 * its origin.
 */
export function phase(nowMs: number, durationMs: number, shift = 0): string {
  const into = (nowMs + shift * durationMs) % durationMs

  return `${(-into / 1000).toFixed(3)}s`
}
