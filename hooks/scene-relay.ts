import type { Channel } from '../types'
import { CHANNELS, PULSE_HOLD_MS } from './channel'
import type { Counts } from './channel'
import { FIELD, live, phase, round, still, stretchOf, traceOf, tracesOf } from './linework'
import type { Point, Trace } from './linework'
import { EMBER } from './look'
import type { Scene, SceneView } from './scene'

/**
 * The relay: a spark in the left margin with a ribbon of traces rising from
 * it, one for each kind of work a turn does, each ending in a node. A tool
 * call sends a pulse from the spark up its trace and lights its node and its
 * name, so the backdrop shows what the session is doing as it does it. A lane
 * is named only while it is lit: a name that never changes is furniture. Each
 * call also leaves a tick on its lane, so the lanes show what the turn has
 * been made of once the pulses are gone. Lines feed the spark from the
 * window's edges, and a second bus climbs the right margin toward the HUD.
 *
 * Everything that happens once (a pulse, a turn starting, a step finishing)
 * is an animation timed from the moment it happened, not from the redraw: the
 * backdrop is redrawn on every state change, and a pulse that restarted with
 * each redraw would stutter whenever two calls came close together. What
 * happens again and again (a signal, the lanes being drawn anew) is timed
 * from the clock for the same reason.
 *
 * Where the app draws the backdrop as a still, none of that moves; the scene
 * then shows the session's state instead: the spark lit while a turn runs,
 * the latest call's lane lit until the session lets it go, the turn's tally,
 * and a lane that is being drawn again as far as it has got by now.
 */

const DANGER = '#e5484d'
const FONT = `"Cascadia Mono","Cascadia Code","JetBrains Mono",Consolas,ui-monospace,monospace`

const SPARK = { x: 292, y: 792, ring: 34, orbit: 41 } as const

/** Twelve rays of uneven reach, so the spark reads as struck rather than ruled. */
const RAY_REACH: readonly number[] = [25, 17, 22, 16, 24, 18, 21, 16, 25, 17, 23, 18]
const RAY_FROM = 8

const RAYS: readonly { d: string; length: number }[] = RAY_REACH.map((reach, index) => {
  const angle = (index * Math.PI) / 6 - Math.PI / 2
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]

  return {
    d: `M${round(SPARK.x + cos * RAY_FROM)} ${round(SPARK.y + sin * RAY_FROM)}L${round(SPARK.x + cos * reach)} ${round(SPARK.y + sin * reach)}`,
    length: reach - RAY_FROM,
  }
})

/**
 * The brackets about the spark: the corners of a square `reach` from its
 * centre to each side, each arm `arm` long. They stand off by `idle` while the
 * session waits and close on the spark while a turn runs, in `lockMs`. Besides
 * the spark's colour it is the one sign of a running turn a still can show,
 * and it clears every line that meets the ring: those leave it within half
 * of `reach` of an axis, and a corner's arms stop well short of that.
 */
const AIM = { reach: 47, arm: 9, idle: 1.13, lockMs: 420 } as const

const AIM_CORNERS = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)
  .map(([across, down]) => {
    const [x, y] = [SPARK.x + across * AIM.reach, SPARK.y + down * AIM.reach]

    return `M${x} ${y - down * AIM.arm}V${y}H${x - across * AIM.arm}`
  })
  .join('')

const NODE = { x: 452, radius: 4.2, firstY: 664, step: 84, pitch: 11, turn: 24 } as const

const LABELS: Readonly<Record<Channel, string>> = { read: 'READ', write: 'WRITE', exec: 'EXEC', link: 'LINK', agent: 'AGENT' }
/** A label's start to the right of its node, and its baseline below the node's centre so the capitals sit level with it. */
const LABEL_GAP = 12
const LABEL_DROP = 2.7

type Lane = { channel: Channel; trace: Trace; node: Point }

/** How far above (negative) or beside the spark's centre its ring is crossed, `across` to the side. */
function chord(across: number): number {
  return Math.sqrt(SPARK.ring ** 2 - across ** 2)
}

// The ribbon: five traces leave the top of the spark's ring side by side and
// peel off to the right one at a time, the outermost first, so no two cross.
const LANES: readonly Lane[] = CHANNELS.map((channel, index) => {
  const across = (2 - index) * NODE.pitch
  const x = SPARK.x + across
  const y = NODE.firstY - index * NODE.step

  return {
    channel,
    node: [NODE.x, y],
    trace: traceOf(
      [
        [x, SPARK.y - chord(across)],
        [x, y + NODE.turn],
        [x + NODE.turn, y],
        [NODE.x - NODE.radius, y],
      ],
      true,
    ),
  }
})

// What feeds the spark: two lines in from the left edge and two up from the
// foot, each ending on the ring.
const FEEDS: readonly Trace[] = [-6, 6].flatMap(across => [
  traceOf(
    [
      [-20, SPARK.y + across],
      [SPARK.x - chord(across), SPARK.y + across],
    ],
    false,
  ),
  traceOf(
    [
      [SPARK.x + across, FIELD.height + 20],
      [SPARK.x + across, SPARK.y + chord(across)],
    ],
    false,
  ),
])

/** The bus in the right margin, up from the foot toward where the HUD sits. */
const RISER: readonly Trace[] = tracesOf({ from: [1310, FIELD.height + 20], walk: [['N', 330], ['NW', 44], ['N', 170]], lines: 3, gap: 12, hasPads: true })

/**
 * Drawing the lines again. Once a cycle the lanes give way together and are
 * drawn anew from the spark, one after another, and half a cycle later the
 * lines of the riser from the foot. Every line is drawn at one `pace`, in
 * field units a millisecond, so it takes as long as it is long (`growMsOf`),
 * and the next starts `staggerMs` after it, before it is done, so the eye is
 * handed on rather than left waiting. Lines all given the same time ran from
 * 222 to 602 units: the short lane crept and the long one raced at nearly
 * three times its speed, and no one hand seemed to draw them. Once whole, a
 * line drawn brighter than the resting hairline takes `settleMs` to dim to
 * it, its lit front `fadeMs` to go out at the node, and the ring that leaves
 * its end `pingMs` to spread and fade.
 *
 * The lines of a group go together, not each at its own turn, for the still's
 * sake: the app shows a still's redraws when it gets to them, a few a second
 * at best and unevenly, and a line that vanished and came back between two of
 * them was never seen to. With the group cleared first, every redraw shows
 * more lines than the one before, whenever it lands.
 */
const RETRACE = { pace: 0.4, staggerMs: 700, settleMs: 800, fadeMs: 220, pingMs: 600 } as const

/**
 * How a line's front moves through its turn: CSS's `cubic-bezier` control
 * points, an even in-and-out like a hand drawing a line, which sets off and
 * lands softly and keeps its pace between (at most 1.6 times the average).
 * The curve before it raced through the middle at nearly three times the
 * average and spent the last quarter of the turn on 4% of the line, so the
 * front seemed to stop short of the node rather than reach it. The animated
 * drawing is timed by it and the still works it out (`grownAt`), so both put
 * the front in one place.
 */
const GROW = [0.37, 0, 0.63, 1] as const

/**
 * The lit front of a line being drawn where the backdrop animates, in field
 * units: a short bright point over a fainter wake and a wide dim halo, each a
 * stretch ending at the front, so the front reads as a point of light trailing
 * light rather than as a dash. Drawn in this order, the point last, on top.
 */
const LEAD = [
  { name: 'r-halo', length: 38, opacity: 0.14, width: 2.6 },
  { name: 'r-wake', length: 16, opacity: 0.5, width: 1.1 },
  { name: 'r-point', length: 4, opacity: 1, width: 1.6 },
] as const

/** The front a still draws, in field units: one stretch, a single frame having no motion to trail. */
const STILL_FRONT = 12

/**
 * Where `GROW` has the front a share `t` of the way through a turn, from 0 to
 * 1, as CSS computes it: the curve's x is solved for `t` by halving (x rises
 * steadily for control points between 0 and 1), and its y read there.
 */
export function grownAt(t: number): number {
  if (t <= 0) {
    return 0
  }

  if (t >= 1) {
    return 1
  }

  const [x1, y1, x2, y2] = GROW
  const along = (s: number, a: number, b: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3
  let low = 0
  let high = 1

  for (let step = 0; step < 32; step++) {
    const middle = (low + high) / 2

    if (along(middle, x1, x2) < t) {
      low = middle
    } else {
      high = middle
    }
  }

  return along((low + high) / 2, y1, y2)
}

/** A line that is drawn again: which half of the cycle its group goes in, and its turn within the group. */
type Wire = { trace: Trace; lane: Lane | null; half: 0 | 1; turn: number }

const WIRES: readonly Wire[] = [
  ...LANES.map((lane, turn): Wire => ({ trace: lane.trace, lane, half: 0, turn })),
  ...RISER.map((trace, turn): Wire => ({ trace, lane: null, half: 1, turn })),
]

/**
 * How far apart a still's redraws are while a line is being drawn: the
 * stagger, so that each shows one line most of the way out, the next not yet
 * begun, and the one before whole. Faster would show more of each line, but
 * every redraw costs the app a moment with no backdrop at all (see `GROUND`).
 */
export const RETRACE_STEP_MS: number = RETRACE.staggerMs

/** How far into the cycle a wire's turn comes. */
function startOf(wire: Wire, retraceMs: number): number {
  return (wire.half * retraceMs) / 2 + wire.turn * RETRACE.staggerMs
}

/** How long a wire's turn lasts: its length at the one pace every line is drawn at. */
function growMsOf(wire: Wire): number {
  return Math.round(wire.trace.length / RETRACE.pace)
}

/**
 * The stretches of every cycle in which a line is being drawn, as
 * milliseconds into it: none when the lines are never drawn again. The
 * session redraws a still through them, and leaves it alone between. A
 * group's stretch lasts until the last of its lines to arrive is whole,
 * which with lines of their own lengths need not be the last to start.
 */
export function retraceWindowsOf(retraceMs: number): readonly (readonly [number, number])[] {
  if (retraceMs <= 0) {
    return []
  }

  return ([0, 1] as const).map(half => {
    const from = (half * retraceMs) / 2
    const arrivals = WIRES.filter(wire => wire.half === half).map(wire => wire.turn * RETRACE.staggerMs + growMsOf(wire))

    return [from, from + Math.max(...arrivals)] as const
  })
}

/** How long before its own turn a wire gives way: from the moment the first of its group starts. */
function waitOf(wire: Wire): number {
  return wire.turn * RETRACE.staggerMs
}

/** How far into its own cycle a wire is `at`: 0 as its turn begins. */
function intoOf(wire: Wire, at: number, retraceMs: number): number {
  return (((at - startOf(wire, retraceMs)) % retraceMs) + retraceMs) % retraceMs
}

/**
 * How much of a wire is drawn at this moment, from 0 to 1: nothing from when
 * its group starts until its own turn, then as far as `GROW` has its front by
 * now. Null while it is at rest, whole.
 */
function grownOf(wire: Wire, view: SceneView): number | null {
  const into = intoOf(wire, view.now, view.retraceMs)
  const growMs = growMsOf(wire)

  if (into < growMs) {
    return grownAt(into / growMs)
  }

  return into >= view.retraceMs - waitOf(wire) ? 0 : null
}

/**
 * When a lane is whole for a call made `at`: at once, unless the lane is
 * being drawn again (given way, or growing back), and then when its line
 * reaches the node. A pulse sent up a lane that was not there ran over empty
 * ground, and its node and name lit orange before the line had grown back to
 * them; the call's light now waits for the line.
 */
function wholeAtOf(lane: Lane, at: number, retraceMs: number): number {
  const wire = WIRES.find(one => one.lane === lane)

  if (wire === undefined || retraceMs <= 0) {
    return at
  }

  const into = intoOf(wire, at, retraceMs)
  const growMs = growMsOf(wire)

  if (into < growMs) {
    return at + growMs - into
  }

  return into >= retraceMs - waitOf(wire) ? at + retraceMs - into + growMs : at
}

/**
 * A registration cross every `CROSS.pitch` units, its arms `CROSS.arm` long.
 * The rows sit `CROSS.lift` above the pitch, which is where none of them lands
 * on a feed or a lane.
 */
const CROSS = { pitch: 200, arm: 5, lift: 40 } as const

/** How far in from either edge the texture reaches, as a share of the field's width: the margins, short of where the words are. */
const MARGIN = 0.28

/**
 * How far down the right margin is kept clear of crosses. The HUD stands
 * there, placed in pixels from the window's corner while the field is scaled
 * to the window, so where a cross lands against it changes with the window's
 * size: at 2560 wide one sat on a corner of the HUD's frame.
 */
const HUD_ROOM = 400

// The ground's texture is a few registration crosses in the margins, and
// deliberately no more. The app keeps the backdrop off screen from the moment
// it is handed a new drawing until that drawing is rasterised, so what the
// ground costs to paint is how long every redraw, each tool call among them,
// blinks the whole backdrop out. A field of fine dots cost 100 to 300 ms
// however it was drawn (a tiled fill behind a mask, a tiled fill with a fade
// painted over it, rows of round dashes, eighteen hundred filled squares);
// without it a redraw is gone for a frame or two. Whatever is added here must
// be weighed the same way: nothing that fills the field, needs a layer of its
// own, or runs to hundreds of marks.
const GROUND = (() => {
  const marks: string[] = []

  for (let x = CROSS.pitch; x < FIELD.width; x += CROSS.pitch) {
    for (let y = CROSS.pitch - CROSS.lift; y < FIELD.height && Math.min(x, FIELD.width - x) <= MARGIN * FIELD.width; y += CROSS.pitch) {
      if (x < FIELD.width / 2 || y >= HUD_ROOM) {
        marks.push(`M${x - CROSS.arm} ${y}h${CROSS.arm * 2}M${x} ${y - CROSS.arm}v${CROSS.arm * 2}`)
      }
    }
  }

  return `<path class="r-ln r-cross" d="${marks.join('')}"/>`
})()

/** Ambient signal speed in field units per second: slow enough to read as weather, not as motion. */
const IDLE_SPEED = 20
const WORKING_SPEED = 46
/** An ambient signal's lit run and the brighter tip at its front, in field units. */
const SIGNAL = { tail: 40, head: 8 } as const

/** A pulse's speed in field units per millisecond, the least time it takes, and its lit run and tip. */
const SHOT = { speed: 0.95, leastMs: 420, tail: 72, head: 12 } as const
/** How long a node stays lit after a pulse reaches it, and after a call fails. */
const FLASH_MS = 1_200
const FAIL_MS = 1_800
/** A turn starting: each ray is struck in turn, and a ring leaves the spark. */
const IGNITE = { rayMs: 380, staggerMs: 45, ringMs: 1_200 } as const
/** A turn ending: the rays cool back to white. */
const COOL_MS = 1_500
/** A step finishing: the nodes light one after another, nearest first. */
const CASCADE = { flashMs: 700, staggerMs: 90 } as const

/** How long a pulse's front takes to reach the node at the end of `trace`. */
function travelMsOf(trace: Trace): number {
  return Math.max(SHOT.leastMs, Math.round(trace.length / SHOT.speed))
}

/**
 * One layer of a pulse on `trace`: a dash of `run` units behind the pulse's
 * front. The front starts at the trace's first point, reaches its last in
 * `travelMs`, and runs on at that speed until the pulse's whole length has
 * left the trace, so every layer ends out of sight.
 *
 * It is stroked in the field's own units, not as a hairline. A hairline's
 * dashes are measured in screen pixels, so in a window larger than the field
 * a pulse timed to reach the node covered only part of the lane before the
 * node lit: at 2560 pixels wide it stopped at the bend.
 */
function shot(trace: Trace, layer: string, run: number, travelMs: number, sinceMs: number): string {
  const reach = trace.length + SHOT.tail
  const durationMs = Math.round((travelMs * reach) / trace.length)

  return (
    `<path class="r-shot ${layer}" d="${trace.d}" stroke-dasharray="${run} ${round(reach + run)}" ` +
    `style="--r-from:${run};--r-to:${round(run - reach)};animation-duration:${durationMs}ms;animation-delay:${-Math.round(sinceMs)}ms"/>`
  )
}

/** A mark that appears once, `afterMs` from now (already under way when that is negative), and is gone again when it ends. */
function once(shape: string, animation: string, durationMs: number, afterMs: number, extra = ''): string {
  return `<${shape} style="animation:${animation} ${durationMs}ms ease-out ${Math.round(afterMs)}ms both${extra}"/>`
}

/** A ring to grow from `radius`; its width is a style rule, so it stays a hairline as it grows. */
function ringAt([x, y]: Point, radius: number, color: string): string {
  return `circle class="r-once r-hoop" cx="${round(x)}" cy="${round(y)}" r="${radius}" stroke="${color}"`
}

function discAt([x, y]: Point, radius: number, color: string): string {
  return `circle class="r-once" cx="${round(x)}" cy="${round(y)}" r="${radius}" fill="${color}"`
}

/** A lane's name in `color`, beside its node. */
function labelIn(lane: Lane, color: string, style = ''): string {
  const [x, y] = lane.node

  return `<text class="r-label" x="${x + LABEL_GAP}" y="${y + LABEL_DROP}" style="fill:${color}${style}">${LABELS[lane.channel]}</text>`
}

/** A node lit in `color`, `afterMs` from now: filled, ringed, and its label raised, each gone again when it ends. */
function lit(lane: Lane, color: string, flashMs: number, afterMs: number): string {
  return (
    once(discAt(lane.node, NODE.radius, color), 'r-flash', flashMs, afterMs) +
    once(ringAt(lane.node, NODE.radius, color), 'r-burst', 700, afterMs, ';--r-grow:4') +
    labelIn(lane, color, `;animation:r-flash ${flashMs}ms ease-out ${Math.round(afterMs)}ms both`)
  )
}

/**
 * The latest call as a still shows it: its lane and node lit, red if the call
 * failed, for as long as the session holds the pulse. The whole lane, because
 * a still has no pulse travelling it to say where the node's light came from.
 * While the lane is being drawn again the still shows it growing back, and
 * lights it once it is whole.
 */
function heldOf(view: SceneView): string {
  const pulse = view.pulse
  const lane = pulse === null ? undefined : LANES.find(one => one.channel === pulse.channel)

  if (pulse === null || lane === undefined) {
    return ''
  }

  const since = view.now - (pulse.failedAt ?? pulse.at)

  if (since < 0 || since >= PULSE_HOLD_MS || wholeAtOf(lane, view.now, view.retraceMs) > view.now) {
    return ''
  }

  const color = pulse.failedAt === null ? EMBER : DANGER
  const [x, y] = lane.node

  return (
    // The colour is a style, not an attribute: `.r-ln` sets the stroke, and a rule outranks an attribute.
    `<path class="r-ln r-held" d="${lane.trace.d}" style="stroke:${color}"/>` +
    `<circle cx="${x}" cy="${y}" r="${NODE.radius}" fill="${color}"/>` +
    labelIn(lane, color)
  )
}

function pulseOf(view: SceneView): string {
  const pulse = view.pulse
  const lane = pulse === null ? undefined : LANES.find(one => one.channel === pulse.channel)

  if (pulse === null || lane === undefined) {
    return ''
  }

  const parts: string[] = []
  // From when the pulse leaves the spark: a lane being drawn again is waited for, so `since` is negative until then.
  const since = view.now - wholeAtOf(lane, pulse.at, view.retraceMs)
  const travelMs = travelMsOf(lane.trace)

  if (view.now >= pulse.at && since < travelMs + FLASH_MS) {
    parts.push(
      once(ringAt([SPARK.x, SPARK.y], SPARK.ring, EMBER), 'r-burst', 450, -since, ';--r-grow:1.5'),
      // A wide faint run under a thin bright one reads as glow, with no filter to pay for.
      shot(lane.trace, 'r-glow', SHOT.tail, travelMs, since),
      shot(lane.trace, 'r-comet', SHOT.tail, travelMs, since),
      shot(lane.trace, 'r-tip', SHOT.head, travelMs, since),
      lit(lane, EMBER, FLASH_MS, travelMs - since),
    )
  }

  const failsAt = pulse.failedAt === null ? null : wholeAtOf(lane, pulse.failedAt, view.retraceMs)

  if (pulse.failedAt !== null && failsAt !== null && view.now >= pulse.failedAt && view.now - failsAt < FAIL_MS) {
    parts.push(lit(lane, DANGER, FAIL_MS, failsAt - view.now))
  }

  return parts.join('')
}

function sparkOf(view: SceneView): string {
  const sinceStart = view.isWorking && view.turnStartedAt !== null ? view.now - view.turnStartedAt : null
  const sinceEnd = !view.isWorking && view.turnEndedAt !== null ? view.now - view.turnEndedAt : null
  const isIgniting = sinceStart !== null && sinceStart >= 0 && sinceStart < IGNITE.rayMs + IGNITE.staggerMs * RAYS.length
  const isCooling = sinceEnd !== null && sinceEnd >= 0 && sinceEnd < COOL_MS
  const centre = `cx="${SPARK.x}" cy="${SPARK.y}"`
  const origin = `transform-origin:${SPARK.x}px ${SPARK.y}px`
  // Where the brackets rest is a plain transform, which a still keeps; the
  // move between the two is an animation over it, ending where they rest.
  const sinceTurned = view.isWorking ? sinceStart : sinceEnd
  const aim =
    `<path class="r-ln r-aim" d="${AIM_CORNERS}" style="${origin}${view.isWorking ? '' : `;transform:scale(${AIM.idle})`}` +
    (sinceTurned !== null && sinceTurned >= 0 && sinceTurned < AIM.lockMs
      ? `;animation:r-lock ${AIM.lockMs}ms cubic-bezier(.3,0,.2,1) ${-Math.round(sinceTurned)}ms both${view.isWorking ? '' : ' reverse'}`
      : '') +
    `"/>`

  const rays = RAYS.map((ray, index) => {
    const animations: string[] = []

    if (view.isWorking) {
      // Neighbouring rays breathe out of step, so the spark flickers instead of blinking.
      animations.push(`r-breathe 2400ms ease-in-out ${phase(view.now, 2_400, (index * 0.618) % 1)} infinite`)
    }

    if (isIgniting && sinceStart !== null) {
      animations.push(`r-run ${IGNITE.rayMs}ms ease-out ${Math.round(index * IGNITE.staggerMs - sinceStart)}ms both`)
    }

    if (isCooling && sinceEnd !== null) {
      animations.push(`r-cool ${COOL_MS}ms ease-out ${-Math.round(sinceEnd)}ms both`)
    }

    const length = round(ray.length)
    const style = animations.length === 0 ? '' : ` style="--r-from:${length};--r-to:0;animation:${animations.join(',')}"`

    return `<path class="r-ln r-ray" d="${ray.d}"${isIgniting ? ` stroke-dasharray="${length}"` : ''}${style}/>`
  })

  return (
    aim +
    `<circle class="r-ln r-ring" ${centre} r="${SPARK.ring}"/>` +
    (view.isWorking ? `<circle class="r-ln r-orbit" ${centre} r="${SPARK.orbit}" style="${origin};animation-delay:${phase(view.now, 16_000)}"/>` : '') +
    (sinceStart !== null && sinceStart >= 0 && sinceStart < IGNITE.ringMs
      ? live(once(ringAt([SPARK.x, SPARK.y], SPARK.ring, EMBER), 'r-burst', IGNITE.ringMs, -sinceStart, ';--r-grow:4.5'))
      : '') +
    rays.join('') +
    `<circle ${centre} r="2.2" class="r-core"/>`
  )
}

function cascadeOf(view: SceneView): string {
  const since = view.stepDoneAt === null ? null : view.now - view.stepDoneAt

  if (since === null || since < 0 || since >= CASCADE.flashMs + CASCADE.staggerMs * LANES.length) {
    return ''
  }

  return LANES.map((lane, index) => once(discAt(lane.node, NODE.radius, '#fff'), 'r-flash', CASCADE.flashMs, index * CASCADE.staggerMs - since)).join('')
}

/** The ambient signal on one trace: `place` is the trace's number among all that carry one. */
function signalOf(trace: Trace, place: number, view: SceneView): string {
  const speed = view.isWorking ? WORKING_SPEED : IDLE_SPEED
  // Each signal crosses its trace and then stays dark for as long again, so
  // about half the traces are lit at any moment.
  const cycle = round(trace.length * 2)
  const durationMs = Math.round((cycle / speed) * 1000)
  // Spread by the golden ratio: neighbours in a bus never fire together.
  const timing = `animation-duration:${durationMs}ms;animation-delay:${phase(view.now, durationMs, (place * 0.618) % 1)}`
  // Both runs end at the signal's front, so the bright tip leads the dim tail.
  const run = (layer: string, length: number) =>
    `<path class="r-ln r-sig ${layer}" d="${trace.d}" stroke-dasharray="${length} ${round(cycle - length)}" ` +
    `style="--r-from:${length};--r-to:${round(length - cycle)};${timing}"/>`

  return run('r-tail', SIGNAL.tail) + run('r-head', SIGNAL.head)
}

const FEED_TRACES = `<path class="r-ln r-trace" d="${FEEDS.map(trace => trace.d).join('')}"/>`

/** Where a wire ends and how big the mark there is: a lane's node, a riser line's pad. */
function endOf(wire: Wire): { at: Point; radius: number } {
  return wire.lane === null ? { at: wire.trace.end, radius: 3.2 } : { at: wire.lane.node, radius: NODE.radius }
}

/**
 * The tally: a tick across a lane for each call it has carried this turn,
 * strung from its node back toward the spark in groups of `group`, `pitch`
 * apart with `groupGap` more between groups. The first stands `lead` short of
 * the node and each reaches `half` either side of the line. `most` is how
 * many a lane holds: what fits the level stretch of the shortest lane, so
 * that every lane's ticks stand in the same columns and can be compared.
 */
const TALLY = { most: 15, pitch: 5, group: 5, groupGap: 3, lead: 7, half: 3 } as const

/**
 * How many calls one tick stands for when the busiest lane has carried
 * `most`: one, until that lane would need more ticks than it holds, then 2,
 * 5, 10, 20 and on. Every lane's ticks are worth the same, so the lanes stay
 * comparable through a long turn instead of all standing full.
 */
export function tickWorthOf(most: number): number {
  const steps = [1, 2, 5]
  let worth = 1

  for (let index = 0; Math.ceil(most / worth) > TALLY.most; index += 1) {
    worth = (steps[index % steps.length] ?? 1) * 10 ** Math.floor(index / steps.length)
  }

  return worth
}

/** A lane's ticks for the calls it has carried, or nothing for a lane that has carried none. */
function tallyOf(lane: Lane, tally: Counts): string {
  const ticks = Math.ceil(tally[lane.channel] / tickWorthOf(Math.max(...CHANNELS.map(channel => tally[channel]))))
  const [x, y] = lane.node
  const marks = Array.from({ length: ticks }, (_, place) => {
    const back = TALLY.lead + place * TALLY.pitch + Math.floor(place / TALLY.group) * TALLY.groupGap

    return `M${round(x - NODE.radius - back)} ${round(y - TALLY.half)}v${TALLY.half * 2}`
  })

  return ticks === 0 ? '' : `<path class="r-ln r-tick" d="${marks.join('')}"/>`
}

/**
 * A wire whole and at rest: its line, the mark at its end and, on a lane, its
 * tally. The tally is the resting wire's, so it gives way with the line when
 * the lane is drawn again and is back when the line is.
 */
function restOf(wire: Wire, view: SceneView): string {
  const {
    at: [x, y],
    radius,
  } = endOf(wire)
  const place = `cx="${round(x)}" cy="${round(y)}"`

  return (
    `<path class="r-ln r-trace" d="${wire.trace.d}"/>` +
    (wire.lane === null
      ? `<circle class="r-ln r-pad" ${place} r="${radius}"/>`
      : `${tallyOf(wire.lane, view.tally)}<circle class="r-ln r-node" ${place} r="${radius}"/><circle ${place} r="1.1" fill="#fff" fill-opacity=".34"/>`)
  )
}

/**
 * A wire for an animated backdrop. Once a cycle the resting line gives way
 * with the rest of its group and, when its turn comes, grows out from the
 * start behind a lit front (`LEAD`). Where the front reaches the end it goes
 * out, a ring leaves the end, and the new line, drawn brighter than it rests,
 * dims into the resting hairline (`settleMs`).
 *
 * Every part is a dash `n` long on the line, its front `n - offset` along it,
 * and runs from offset `n` to `n - length`: so the line and each layer of its
 * front, timed by one curve on one clock, keep one front at every frame.
 *
 * The line being drawn is not the resting hairline with a dash run along it,
 * for the reason a pulse is not (see `shot`): a hairline's dashes are measured
 * in screen pixels, so a dash as long as the line would cover only part of it
 * in a large window. The drawn line is stroked in the field's own units.
 */
function liveWire(wire: Wire, place: number, view: SceneView): string {
  const key = WIRES.indexOf(wire)
  const length = wire.trace.length
  const { at, radius } = endOf(wire)
  const run = (layer: string, motion: string, dash: number) =>
    `<path class="${layer}" d="${wire.trace.d}" stroke-dasharray="${round(dash)} ${round(length + dash)}" style="--r-from:${round(dash)};--r-to:${round(dash - length)};animation-name:${motion}-${key}"/>`

  return (
    // The delay is a property of the group, read by each animation in it, so the wire's parts keep one clock.
    `<g style="--r-at:${phase(view.now, view.retraceMs, -startOf(wire, view.retraceMs) / view.retraceMs)}">` +
    `<g class="r-rest" style="animation-name:r-rest-${key}">${restOf(wire, view)}${signalOf(wire.trace, place, view)}</g>` +
    run('r-pen', 'r-draw', length) +
    LEAD.map(layer => run(`r-lead ${layer.name}`, 'r-lead', layer.length)).join('') +
    `<${ringAt(at, radius, '#fff')} style="opacity:0;animation:r-ping-${key} ${view.retraceMs}ms linear var(--r-at) infinite"/>` +
    `</g>`
  )
}

/**
 * A wire for a still: whole at rest, gone while it waits for its turn, and
 * during it as far as it has been drawn by now, with its front lit. Each
 * redraw of the still through a turn shows it further along. Where the
 * system asks for reduced motion the wire stays whole throughout: lines that
 * jump forward frame by frame are motion too.
 */
function stillWire(wire: Wire, view: SceneView): string {
  const grown = grownOf(wire, view)

  if (grown === null) {
    return restOf(wire, view)
  }

  const reach = wire.trace.length * grown
  const drawn = stretchOf(wire.trace, 0, reach)
  const nib = stretchOf(wire.trace, reach - STILL_FRONT, reach)

  return (
    `<g class="r-part">` +
    (drawn === '' ? '' : `<path class="r-ln r-trace" d="${drawn}"/>`) +
    (nib === '' ? '' : `<path class="r-ln r-front" d="${nib}"/>`) +
    `</g><g class="r-whole">${restOf(wire, view)}</g>`
  )
}

/** The lanes and the riser: drawn again in turn where the scene is told how often, and simply there where it is not. */
function wiresOf(view: SceneView): string {
  if (view.retraceMs <= 0) {
    return WIRES.map(wire => restOf(wire, view)).join('') + live(WIRES.map((wire, turn) => signalOf(wire.trace, FEEDS.length + turn, view)).join(''))
  }

  return (
    live(WIRES.map((wire, turn) => liveWire(wire, FEEDS.length + turn, view)).join('')) + still(WIRES.map(wire => stillWire(wire, view)).join(''))
  )
}

/** A share of the cycle as a keyframe's place in it. */
function share(ms: number, retraceMs: number): string {
  return `${Math.round((ms / retraceMs) * 100_000) / 1_000}%`
}

/**
 * The keyframes a wire's turn is drawn by, named for its place in `WIRES`.
 * The turn is a sliver at the start of a cycle-long loop on the wire's own
 * clock, as long as the wire takes to draw; the wait before it, when the wire
 * has given way with its group, is the sliver at the loop's end.
 */
function turnStyleOf(wire: Wire, retraceMs: number, grow: string): string {
  const key = WIRES.indexOf(wire)
  const growMs = growMsOf(wire)
  const wait = waitOf(wire)
  const done = share(growMs, retraceMs)
  // A keyframe a hair after `done`: the resting hairline comes back at once, under the drawn line as it dims.
  const after = share(growMs + 1, retraceMs)
  const out = share(growMs + RETRACE.fadeMs, retraceMs)
  const settled = share(growMs + RETRACE.settleMs, retraceMs)
  const pinged = share(growMs + RETRACE.pingMs, retraceMs)
  const back = `0%,${done}{opacity:0}${after}`
  const away = share(retraceMs - wait, retraceMs)
  const gone = share(retraceMs - wait + 1, retraceMs)

  return (
    `@keyframes r-rest-${key}{${wait === 0 ? `${back},100%{opacity:1}` : `${back}{opacity:1}${away}{opacity:1}${gone},100%{opacity:0}`}}` +
    `@keyframes r-draw-${key}{0%{stroke-dashoffset:var(--r-from);opacity:1;animation-timing-function:${grow}}` +
    `${done}{stroke-dashoffset:var(--r-to);opacity:1;animation-timing-function:ease-out}${settled},100%{stroke-dashoffset:var(--r-to);opacity:0}}` +
    `@keyframes r-lead-${key}{0%{stroke-dashoffset:var(--r-from);opacity:1;animation-timing-function:${grow}}` +
    `${done}{stroke-dashoffset:var(--r-to);opacity:1;animation-timing-function:ease-in}${out},100%{stroke-dashoffset:var(--r-to);opacity:0}}` +
    `@keyframes r-ping-${key}{0%,${done}{opacity:0;transform:scale(1)}${after}{opacity:.8;transform:scale(1);animation-timing-function:ease-out}` +
    `${pinged},100%{opacity:0;transform:scale(3.2)}}`
  )
}

/** The rules the lines drawn again are drawn by: their parts, and each wire's turn. */
function retraceStyle(view: SceneView, signal: string): string {
  if (view.retraceMs <= 0) {
    return ''
  }

  // Each part names its wire's keyframes in its own style; the rules here give the rest of the animation.
  const cycle = `${view.retraceMs}ms linear var(--r-at) infinite`
  const grow = `cubic-bezier(${GROW.join(',')})`

  return (
    `.r-rest{animation:${cycle}}` +
    `.r-pen{fill:none;stroke:#fff;stroke-opacity:.42;stroke-width:.7;stroke-linejoin:round;opacity:0;animation:${cycle}}` +
    `.r-lead{fill:none;stroke:${signal};stroke-linejoin:round;stroke-linecap:round;opacity:0;animation:${cycle}}` +
    LEAD.map(layer => `.${layer.name}{stroke-opacity:${layer.opacity};stroke-width:${layer.width}}`).join('') +
    `.r-front{stroke:${signal};stroke-opacity:.95;stroke-width:1.5}` +
    `.r-whole{display:none}` +
    WIRES.map(wire => turnStyleOf(wire, view.retraceMs, grow)).join('') +
    `@media (prefers-reduced-motion:reduce){.r-part{display:none}.r-whole{display:inline}}`
  )
}

export const relay: Scene = view => {
  const signal = view.isWorking ? EMBER : '#fff'
  const style =
    `.r-ln{fill:none;stroke:#fff;stroke-width:1;vector-effect:non-scaling-stroke;stroke-linejoin:round;stroke-linecap:round}` +
    `.r-cross{stroke-opacity:.12}.r-trace{stroke-opacity:.14}.r-ring{stroke-opacity:.22}` +
    `.r-aim{stroke-opacity:${view.isWorking ? 0.5 : 0.22};stroke-linecap:square;stroke-linejoin:miter}` +
    `.r-pad{fill:#000;stroke-opacity:.22}.r-node{fill:#000;stroke-opacity:.34}.r-tick{stroke-opacity:.4;stroke-linecap:butt}` +
    `.r-label{font:7.5px ${FONT};letter-spacing:.2em}` +
    `.r-ray{stroke:${signal};stroke-opacity:${view.isWorking ? 0.95 : 0.34}}` +
    `.r-core{fill:${view.isWorking ? EMBER : '#8e8e97'}}` +
    `.r-orbit{stroke-opacity:.42;stroke-dasharray:1.5 7.2;animation:r-spin 16s linear infinite}` +
    `.r-sig{stroke:${signal};animation-name:r-run;animation-timing-function:linear;animation-iteration-count:infinite}` +
    `.r-tail{stroke-opacity:${view.isWorking ? 0.45 : 0.2}}.r-head{stroke-opacity:${view.isWorking ? 0.95 : 0.55}}` +
    // Linear, so the pulse's front is on the node exactly when the node lights.
    `.r-shot{fill:none;stroke-linejoin:round;stroke-linecap:round;animation-name:r-run;animation-timing-function:linear;animation-fill-mode:both}` +
    `.r-glow{stroke:${EMBER};stroke-opacity:.2;stroke-width:4.5}.r-comet{stroke:${EMBER};stroke-opacity:.95;stroke-width:1.1}` +
    `.r-tip{stroke:#fff;stroke-width:1.5}` +
    `.r-once{transform-box:fill-box;transform-origin:center}.r-hoop{fill:none;stroke-width:1.2;vector-effect:non-scaling-stroke}.r-held{stroke-opacity:.6}` +
    retraceStyle(view, signal) +
    `@keyframes r-run{from{stroke-dashoffset:var(--r-from)}to{stroke-dashoffset:var(--r-to)}}` +
    `@keyframes r-spin{to{transform:rotate(360deg)}}` +
    `@keyframes r-lock{from{transform:scale(${AIM.idle})}to{transform:scale(1)}}` +
    `@keyframes r-breathe{0%,100%{stroke-opacity:.95}50%{stroke-opacity:.45}}` +
    `@keyframes r-cool{from{stroke:${EMBER};stroke-opacity:.95}to{stroke:#fff;stroke-opacity:.34}}` +
    `@keyframes r-flash{0%{opacity:0}6%{opacity:1}100%{opacity:0}}` +
    `@keyframes r-burst{0%{opacity:0;transform:scale(1)}6%{opacity:.8}100%{opacity:0;transform:scale(var(--r-grow))}}` +
    // The brackets' move is set on the mark itself, which only an important rule outranks.
    `@media (prefers-reduced-motion:reduce){.r-ray,.r-orbit{animation:none}.r-aim{animation:none!important}}`

  return {
    style,
    // What moves is drawn for an animated backdrop alone: at rest a signal is
    // a dash stuck at the start of its trace, and a pulse a node that stays lit.
    marks:
      GROUND +
      FEED_TRACES +
      live(FEEDS.map((trace, place) => signalOf(trace, place, view)).join('')) +
      wiresOf(view) +
      sparkOf(view) +
      live(cascadeOf(view) + pulseOf(view)) +
      still(heldOf(view)),
  }
}
