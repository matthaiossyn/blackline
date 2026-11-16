import { FIELD, phase, round, tracesOf } from './linework'
import type { Bus, Trace } from './linework'
import { EMBER } from './look'
import type { Scene } from './scene'

/**
 * The first Blackline scene, kept as it shipped: buses of hairline traces in
 * the window's margins, each carrying one slow signal. It shows whether a
 * turn is running and nothing else; what happens within a turn is left to the
 * scene that came after it.
 */

// Every bus enters from an edge. Kept to the margins: x under 380 or over
// 1220, y under 110 or over 890, and nothing above y 430 on the right.
const BUSES: readonly Bus[] = [
  { from: [-20, 646], walk: [['E', 150], ['NE', 70], ['N', 290], ['NE', 56], ['E', 96]], lines: 3, gap: 13, hasPads: true },
  { from: [-20, 884], walk: [['E', 196], ['SE', 52], ['S', 120]], lines: 2, gap: 13, hasPads: false },
  { from: [118, -20], walk: [['S', 58], ['SE', 44], ['E', 250]], lines: 2, gap: 13, hasPads: true },
  { from: [1620, 566], walk: [['W', 132], ['SW', 60], ['S', 236], ['SW', 44], ['W', 84]], lines: 3, gap: 13, hasPads: true },
  { from: [1620, 872], walk: [['W', 250], ['NW', 40], ['N', 70]], lines: 2, gap: 13, hasPads: true },
]

/** Signal speed in field units per second: slow enough to read as weather, not as motion. */
const IDLE_SPEED = 20
const WORKING_SPEED = 46

/** The lit run of a trace, in field units. */
const SIGNAL_LENGTH = 34

const TRACES: readonly Trace[] = BUSES.flatMap(tracesOf)

/** Registration crosses on a coarse lattice: the faintest layer, a sense of measured space. */
const CROSSES: string = (() => {
  const marks: string[] = []

  for (let x = 200; x < FIELD.width; x += 200) {
    for (let y = 200; y < FIELD.height; y += 200) {
      marks.push(`M${x - 5} ${y}h10M${x} ${y - 5}v10`)
    }
  }

  return marks.join('')
})()

export const traces: Scene = view => {
  const speed = view.isWorking ? WORKING_SPEED : IDLE_SPEED
  const signals = TRACES.map((trace, index) => {
    // Each signal crosses its trace and then stays dark for as long again, so
    // about half the traces are lit at any moment.
    const cycle = trace.length * 2
    const durationMs = Math.round((cycle / speed) * 1000)
    // Spread by the golden ratio: neighbours in a bus never fire together.
    const shift = (index * 0.618) % 1

    return (
      `<path class="s-signal" d="${trace.d}" stroke-dasharray="${SIGNAL_LENGTH} ${round(cycle - SIGNAL_LENGTH)}" ` +
      `style="--s-cycle:${round(cycle)};animation-duration:${durationMs}ms;animation-delay:${phase(view.now, durationMs, shift)}"/>`
    )
  })
  const pads = TRACES.filter(trace => trace.hasPad).map(
    trace => `<circle class="s-pad" cx="${round(trace.end[0])}" cy="${round(trace.end[1])}" r="3.2"/>`,
  )

  const style =
    `.s-trace,.s-pad,.s-cross,.s-signal{fill:none;vector-effect:non-scaling-stroke;stroke-width:1}` +
    `.s-cross{stroke:#fff;stroke-opacity:.07}` +
    `.s-trace{stroke:#fff;stroke-opacity:.1;stroke-linejoin:round}` +
    `.s-pad{stroke:#fff;stroke-opacity:.22;fill:#000}` +
    `.s-signal{stroke:${view.isWorking ? EMBER : '#fff'};stroke-opacity:${view.isWorking ? 0.9 : 0.5};stroke-linecap:round;` +
    `animation-name:s-run;animation-timing-function:linear;animation-iteration-count:infinite}` +
    `@keyframes s-run{from{stroke-dashoffset:var(--s-cycle)}to{stroke-dashoffset:0}}` +
    `@media (prefers-reduced-motion:reduce){.s-signal{animation:none;stroke-opacity:0}}`
  const marks =
    `<path class="s-cross" d="${CROSSES}"/>` +
    `<path class="s-trace" d="${TRACES.map(trace => trace.d).join('')}"/>` +
    signals.join('') +
    pads.join('')

  return { style, marks }
}
