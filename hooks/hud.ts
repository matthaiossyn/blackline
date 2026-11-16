import type { Deploy, HudMode, JobLine, Mission, Step, UsageWindow } from '../types'
import { RUNNING_CAP, progressOf, stageLabelOf, stageSpansOf } from './deploy'
import type { DeployProgress, StageSpan } from './deploy'
import { EMBER } from './look'
import { durationText, durationsOf, etaOf } from './mission'
import { MOTION, live, phase, still } from './linework'
import { resetTextOf } from './usage'

/**
 * The session HUD: a column of SVG pinned to the backdrop's top right. It is
 * drawn once per state change and then left alone, so everything that moves
 * between changes (the countdown, the ring, the deploy bar) is a CSS
 * animation set up from the clock at draw time. Redrawing the backdrop each
 * second to tick a number would reload the whole scene every second.
 */

export type HudView = {
  now: number
  mode: HudMode
  /** When the running turn started; null while the session is idle. */
  turnStartedAt: number | null
  mission: Mission | null
  deploy: Deploy | null
  jobs: readonly JobLine[]
  /** The plan's usage limits, in the order they are listed. */
  usage: readonly UsageWindow[]
}

/** The column's width, and its margins from the top and right of where it is seated, in CSS pixels. */
export const HUD = { width: 292, right: 28, top: 84 } as const

/**
 * The desktop app's own furniture, in CSS pixels as measured on it. The
 * sidebar and the session rail are opaque panels over the backdrop, and the
 * conversation is a centred column between them. A scene is not told which
 * panels are open, so the HUD is seated for the fullest layout its window has
 * room for: a column in the window's corner sat under the rail whenever the
 * rail was open.
 */
const APP = { sidebar: 224, rail: 320, column: 768 } as const

/** The ring and clock alone, without the body under them. */
const HEAD_WIDTH = 150
/** The least clear space between the HUD and the words. */
const CLEARANCE = 20

/** The narrowest window in which `width` of HUD fits in the margin beside the conversation, with `panels` of the app's open. */
function fitsFrom(width: number, panels: number): number {
  return panels + APP.column + 2 * (width + HUD.right + CLEARANCE)
}

/** From this width the whole column fits left of the rail: it is seated there, where the rail cannot cover it. */
export const SEAT_INSET_FROM = fitsFrom(HUD.width, APP.sidebar + APP.rail)
/** Under this width the column would sit on the words even in the corner: only the clock is kept. */
const BODY_FROM = fitsFrom(HUD.width, APP.sidebar)
/** Under this width not even the clock fits beside the words. */
const HEAD_FROM = fitsFrom(HEAD_WIDTH, APP.sidebar)

const FONT = `"Cascadia Mono","Cascadia Code","JetBrains Mono",Consolas,ui-monospace,monospace`
const WHITE = '#f4f4f5'
const SECOND = '#b4b4bb'
const MUTED = '#8e8e97'
const AMBER = '#e0a53a'
const DANGER = '#e5484d'

/** A monospace glyph's advance as a share of the font size: Cascadia's, and close enough for the fallbacks. */
const ADVANCE = 0.6
/** One roller cell, in em: wider and taller than a digit so its neighbours on the strip stay out of view. */
const CELL = { width: 0.62, height: 1.3 } as const
/** How long a digit takes to roll to the next. */
const SLIDE_MS = 320
/** Past this a clock would need a third minutes digit; it is written out in hours instead. */
const CLOCK_LIMIT_MS = 100 * 60_000
const STEP_ROWS = 6

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…` : text
}

function fixed(value: number): string {
  return String(Math.round(value * 100) / 100)
}

/**
 * A moment as a time of day, `HH:MM`. A still cannot count, and a count that
 * stopped at the last redraw reads as a wrong one; the time a thing started
 * or is due stays true however long the still stands.
 */
function timeOfDay(at: number): string {
  const moment = new Date(at)

  return `${String(moment.getHours()).padStart(2, '0')}:${String(moment.getMinutes()).padStart(2, '0')}`
}

/** Words wrapped to at most `lines` lines of `width` characters, the last one cut. */
function wrap(text: string, width: number, lines: number): string[] {
  const rows: string[] = []
  let row = ''

  for (const word of text.split(' ')) {
    if (row !== '' && row.length + 1 + word.length > width) {
      rows.push(row)
      row = word
    } else {
      row = row === '' ? word : `${row} ${word}`
    }
  }

  if (row !== '') {
    rows.push(row)
  }

  const kept = rows.slice(0, lines)
  const last = kept.at(-1)

  if (last !== undefined) {
    kept[kept.length - 1] = cut(rows.length > lines ? `${last} …` : last, width)
  }

  return kept
}

/** What a drawing collects on its way: the keyframes and clip shapes its rollers need, each once. */
type Sheet = { keyframes: Map<string, string>; clips: Map<number, string> }

/**
 * One rolling digit: a strip of glyphs behind a one-cell window, stepped by a
 * looping animation. `value` is the digit showing now and `intoMs` how long
 * it has shown; `runMs` stops the strip after that long (a countdown at
 * zero), and `startMs` holds it at its first glyph until then.
 */
type Roll = { count: number; periodMs: number; value: number; intoMs: number; isUp: boolean; runMs: number | null; startMs: number }

function rollerOf(sheet: Sheet, roll: Roll, x: number, y: number, size: number): string {
  const slide = Math.round(Math.min(0.5, SLIDE_MS / roll.periodMs) * 1000) / 1000
  const name = `h-r${roll.count}-${Math.round(slide * 1000)}`

  if (!sheet.keyframes.has(name)) {
    const frames: string[] = []

    for (let index = 0; index < roll.count; index += 1) {
      const at = `transform:translateY(${fixed(-index * CELL.height)}em)`

      frames.push(`${((index / roll.count) * 100).toFixed(4)}%{${at}}`, `${(((index + 1 - slide) / roll.count) * 100).toFixed(4)}%{${at}}`)
    }

    frames.push(`100%{transform:translateY(${fixed(-roll.count * CELL.height)}em)}`)
    sheet.keyframes.set(name, `@keyframes ${name}{${frames.join('')}}`)
  }

  if (!sheet.clips.has(size)) {
    sheet.clips.set(
      size,
      `<clipPath id="h-clip-${size}"><rect x="0" y="${fixed(-0.98 * size)}" width="${fixed(CELL.width * size)}" height="${fixed(CELL.height * size)}"/></clipPath>`,
    )
  }

  // The strip ends on its first glyph again, so the loop's last slide lands on a digit.
  const digits = Array.from({ length: roll.count + 1 }, (_, index) => (roll.isUp ? index % roll.count : (roll.count - 1 - index + roll.count) % roll.count))
  const place = roll.isUp ? roll.value : roll.count - 1 - roll.value
  const progressedMs = place * roll.periodMs + roll.intoMs
  const durationMs = roll.count * roll.periodMs
  const iterations = roll.runMs === null ? 'infinite' : ((progressedMs + Math.max(0, roll.runMs)) / durationMs).toFixed(6)
  const glyphs = digits.map((digit, index) => `<text x="${fixed(CELL.width / 2)}em" y="${fixed(index * CELL.height)}em">${digit}</text>`).join('')

  return (
    `<g transform="translate(${fixed(x)} ${fixed(y)})" clip-path="url(#h-clip-${size})" font-size="${size}">` +
    `<g class="h-roll" style="animation-name:${name};animation-duration:${durationMs}ms;` +
    `animation-delay:${Math.round(roll.startMs - progressedMs)}ms;animation-iteration-count:${iterations}">${glyphs}</g></g>`
  )
}

/** The four rollers of an `mm:ss` clock counting down from `ms`, or up from it. */
function clockRolls(isUp: boolean, ms: number, startMs: number): Roll[] {
  const whole = isUp ? Math.floor(ms / 1000) : Math.ceil(ms / 1000)
  const part = isUp ? ms - whole * 1000 : whole * 1000 - ms
  const runMs = isUp ? null : ms
  // A digit last changed when the digits to its right last wrapped: that long ago, plus the part second.
  const since = (span: number) => (isUp ? whole % span : span - 1 - (whole % span)) * 1000 + part

  return [
    { count: 10, periodMs: 600_000, value: Math.floor(whole / 600) % 10, intoMs: since(600), isUp, runMs, startMs },
    { count: 10, periodMs: 60_000, value: Math.floor(whole / 60) % 10, intoMs: since(60), isUp, runMs, startMs },
    { count: 6, periodMs: 10_000, value: Math.floor(whole / 10) % 6, intoMs: since(10), isUp, runMs, startMs },
    { count: 10, periodMs: 1_000, value: whole % 10, intoMs: part, isUp, runMs, startMs },
  ]
}

function clockWidth(size: number): number {
  return (CELL.width * 4 + 0.36) * size
}

/** An `mm:ss` clock at `x`, baseline `y`. Durations too long for two minute digits are written out, unticking. */
function clockOf(sheet: Sheet, isUp: boolean, ms: number, startMs: number, x: number, y: number, size: number): string {
  if (ms >= CLOCK_LIMIT_MS) {
    return `<text x="${fixed(x)}" y="${fixed(y)}" font-size="${size}">${durationText(ms)}</text>`
  }

  const cell = CELL.width * size
  const [tens, ones, tenSeconds, seconds] = clockRolls(isUp, Math.max(0, ms), startMs)

  if (tens === undefined || ones === undefined || tenSeconds === undefined || seconds === undefined) {
    return ''
  }

  return (
    rollerOf(sheet, tens, x, y, size) +
    rollerOf(sheet, ones, x + cell, y, size) +
    `<text x="${fixed(x + cell * 2 + 0.18 * size)}" y="${fixed(y - 0.06 * size)}" font-size="${size}" text-anchor="middle">:</text>` +
    rollerOf(sheet, tenSeconds, x + cell * 2 + 0.36 * size, y, size) +
    rollerOf(sheet, seconds, x + cell * 3 + 0.36 * size, y, size)
  )
}

/** A style that fades its element out (or in) once `afterMs` has passed, and holds it that way. */
function fade(isIn: boolean, afterMs: number): string {
  return `style="animation:${isIn ? 'h-in' : 'h-out'} 400ms linear ${Math.round(afterMs)}ms both"`
}

/**
 * A countdown to `at` that turns into a count of the overrun when it gets
 * there, with no redraw: both clocks are drawn, and the moment swaps them.
 */
function deadlineOf(sheet: Sheet, at: number, now: number, x: number, y: number, size: number): string {
  const left = at - now
  const sign = (when: string) => `<text x="${fixed(x)}" y="${fixed(y)}" font-size="${size}" ${when}>+</text>`
  const shift = ADVANCE * size + 2

  if (left <= 0) {
    return `<g fill="${AMBER}">${sign('')}${clockOf(sheet, true, -left, 0, x + shift, y, size)}</g>`
  }

  return (
    `<g ${fade(false, left)}>${clockOf(sheet, false, left, 0, x, y, size)}</g>` +
    `<g fill="${AMBER}" ${fade(true, left)}>${sign('')}${clockOf(sheet, true, 0, left, x + shift, y, size)}</g>`
  )
}

const RING = { x: 24, y: 30, radius: 19 } as const
const CIRCUMFERENCE = 2 * Math.PI * RING.radius

/** The ring: an orbit that turns while a turn runs, and an arc that fills toward the ETA. */
function ringOf(view: HudView, arc: { from: number; overMs: number } | null, isDone: boolean): string {
  const isWorking = view.turnStartedAt !== null
  const center = `cx="${RING.x}" cy="${RING.y}"`
  const turn = `transform="rotate(-90 ${RING.x} ${RING.y})"`
  const parts = [`<circle ${center} r="${RING.radius}" class="h-line"/>`]

  if (isWorking) {
    parts.push(
      `<circle ${center} r="${RING.radius + 5}" class="h-orbit" style="transform-origin:${RING.x}px ${RING.y}px;animation-delay:${phase(view.now, 16_000)}"/>`,
    )
  }

  if (isDone) {
    parts.push(
      `<circle ${center} r="${RING.radius}" fill="none" stroke="${WHITE}" stroke-width="1.5"/>`,
      `<path d="M${RING.x - 7} ${RING.y}l5 5 9-10" fill="none" stroke="${WHITE}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
  } else {
    if (arc !== null) {
      const from = CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, arc.from)))
      const moving = arc.overMs > 0 ? `;animation:h-fill ${Math.round(arc.overMs)}ms linear both` : ''

      parts.push(
        `<circle ${center} r="${RING.radius}" ${turn} fill="none" stroke="${EMBER}" stroke-width="2" stroke-linecap="round" ` +
          `stroke-dasharray="${fixed(CIRCUMFERENCE)}" style="--h-from:${fixed(from)};stroke-dashoffset:${fixed(from)}${moving}"/>`,
      )
    }

    parts.push(
      isWorking
        ? `<circle ${center} r="2.6" fill="${EMBER}" class="h-breathe" style="animation-delay:${phase(view.now, 2_400)}"/>`
        : `<circle ${center} r="2" fill="${MUTED}"/>`,
    )
  }

  return parts.join('')
}

/** At most STEP_ROWS rows of a list: the finished ones folded into a count, then the active step and what follows. */
function stepRowsOf(steps: readonly Step[]): { folded: number; shown: Step[]; more: number } {
  if (steps.length <= STEP_ROWS) {
    return { folded: 0, shown: [...steps], more: 0 }
  }

  const firstOpen = steps.findIndex(step => step.status !== 'done')
  // One finished step stays above the active one, for the sense of where the list is.
  const from = Math.max(0, Math.min(firstOpen === -1 ? steps.length : firstOpen - 1, steps.length - (STEP_ROWS - 1)))
  const room = STEP_ROWS - (from > 0 ? 1 : 0)
  const hasMore = steps.length - from > room
  const shown = steps.slice(from, from + room - (hasMore ? 1 : 0))

  return { folded: from, shown, more: steps.length - from - shown.length }
}

/** The frame's corners: how far outside the column they stand, and how long their arms are. */
const FRAME = { out: 12, arm: 7 } as const
/** The lowest ink of the head alone, where the frame of a HUD with no body under it closes. */
const HEAD_FOOT = 58
/** The head when all it says is that the session is ready: narrower, so its frame does not close around nothing. */
const READY_WIDTH = 96

/**
 * Four corners about the column, `width` across, from above its ring to under
 * `foot`. The HUD is words on an empty ground, and without an edge it reads as
 * text that happens to be there; corners give it one without a box's four
 * lines. They sit on half pixels, where a line one pixel wide is drawn sharp.
 */
function frameOf(width: number, foot: number): string {
  const [left, right, top, bottom] = [-FRAME.out + 0.5, width + FRAME.out - 0.5, -FRAME.out / 2 + 0.5, foot + FRAME.out - 0.5]
  const corner = (x: number, y: number, across: number, down: number) => `M${x} ${y + down * FRAME.arm}V${y}H${x + across * FRAME.arm}`

  return `<path class="h-line h-frame" d="${corner(left, top, 1, 1)}${corner(right, top, -1, 1)}${corner(right, bottom, -1, -1)}${corner(left, bottom, 1, -1)}"/>`
}

/** The strip's height, the gap between its segments (narrower from `tightFrom` steps), and the least a segment may be. */
const STRIP = { height: 2, gap: 3, tightGap: 2, tightFrom: 17, least: 3 } as const

/**
 * The steps as a strip across the column, a segment each: white once done,
 * ember while it runs, dim until then. It is the list at a glance, and it
 * still shows every step when the list under it folds. Segments start and end
 * on whole pixels, so their ends are sharp and the gaps between them even.
 * With more steps than can be told apart it is one bar, filled as far as the
 * steps done: this mod's own list stops well short of that, but a plan taken
 * over from the companion is as long as it was written.
 */
function stripOf(view: HudView, steps: readonly Step[], y: number): string {
  const gap = steps.length >= STRIP.tightFrom ? STRIP.tightGap : STRIP.gap
  const pitch = (HUD.width + gap) / steps.length
  const rect = (x: number, width: number, rest: string) => `<rect x="${fixed(x)}" y="${y}" width="${fixed(width)}" height="${STRIP.height}" ${rest}/>`

  if (pitch - gap < STRIP.least) {
    const done = steps.filter(step => step.status === 'done').length / steps.length

    return rect(0, HUD.width, 'class="h-dim"') + rect(0, HUD.width * done, 'class="h-sealed"')
  }

  return steps
    .map((step, index) => {
      const x = Math.round(index * pitch)
      const width = Math.round((index + 1) * pitch) - gap - x

      if (step.status === 'done') {
        // Lit as the step finishes and cooling to white, as its row in the list does.
        const sealing = step.doneAt === null ? '' : ` style="animation:h-seal 2600ms ease-out ${Math.min(0, step.doneAt - view.now)}ms both"`

        return rect(x, width, `class="h-sealed"${sealing}`)
      }

      return step.status === 'active'
        ? rect(x, width, `fill="${EMBER}" class="h-breathe" style="animation-delay:${phase(view.now, 2_400)}"`)
        : rect(x, width, 'class="h-dim"')
    })
    .join('')
}

const ROW = 18
const TITLE_SIZE = 11.5

function stepsOf(view: HudView, mission: Mission, top: number): { svg: string; height: number } {
  const { folded, shown, more } = stepRowsOf(mission.steps)
  const took = durationsOf(mission)
  // A finished row gives its right end to the time it took; the others run the full width.
  const titleWidth = (hasTime: boolean) => Math.floor((HUD.width - 20 - (hasTime ? 34 : 0)) / (TITLE_SIZE * ADVANCE))
  const rows: string[] = []
  let y = top

  const caption = (text: string) => {
    rows.push(`<text x="20" y="${y}" class="h-note">${esc(text)}</text>`)
    y += ROW
  }

  if (folded > 0) {
    caption(`${folded} done`)
  }

  for (const [index, step] of shown.entries()) {
    const title = esc(cut(step.title, titleWidth(step.status === 'done')))
    // A step still to come carries its place in the whole list, which a folded list would otherwise hide.
    const number = (color: string, moving = '') =>
      `<text x="0" y="${fixed(y - 0.7)}" class="h-num${moving === '' ? '' : ' h-breathe'}" fill="${color}"${moving}>${String(folded + index + 1).padStart(2, '0')}</text>`

    if (step.status === 'done') {
      const ms = took.get(step)
      // The row arrives lit and cools: a step finishing is the one event worth a glance.
      const cooling = step.doneAt === null ? '' : ` style="animation:h-cool 2600ms ease-out ${Math.min(0, step.doneAt - view.now)}ms both"`

      rows.push(
        `<g${cooling} fill="${MUTED}"><path d="M4 ${y - 4}l3 3 5.5-6.5" class="h-check"/>` +
          `<text x="20" y="${y}" font-size="${TITLE_SIZE}">${title}</text>` +
          (ms === undefined ? '' : `<text x="${HUD.width}" y="${y}" class="h-note" text-anchor="end">${durationText(ms)}</text>`) +
          `</g>`,
      )
    } else if (step.status === 'active') {
      const rising = step.startedAt === null ? '' : ` style="animation:h-rise 500ms ease-out ${Math.min(0, step.startedAt - view.now)}ms both"`

      rows.push(
        `<g${rising}>${number(EMBER, ` style="animation-delay:${phase(view.now, 2_400)}"`)}` +
          `<text x="20" y="${y}" font-size="${TITLE_SIZE}" fill="${WHITE}">${title}</text></g>`,
      )
    } else {
      rows.push(`${number(MUTED)}<text x="20" y="${y}" font-size="${TITLE_SIZE}" fill="${SECOND}">${title}</text>`)
    }

    y += ROW
  }

  if (more > 0) {
    caption(`+${more} more`)
  }

  return { svg: rows.join(''), height: y - top }
}

function ruleOf(y: number): string {
  return `<path d="M0 ${y}H${HUD.width}" class="h-line"/>`
}

/** The deploy's stage strip: the gap between stages, and the least a stage is drawn, so a stage of seconds still shows. */
const STAGE_STRIP = { gap: 2, least: 3 } as const

/**
 * Segments across `width` on whole pixels, each as long as its weight's
 * share, none shorter than `least`: the ones whose share would fall under it
 * take the least, and the rest share what is left.
 */
function segmentsOf(weights: readonly number[], width: number, gap: number, least: number): { x: number; width: number }[] {
  const room = width - gap * Math.max(0, weights.length - 1)
  const short = new Set<number>()
  const weightLeft = () => weights.reduce((sum, weight, index) => (short.has(index) ? sum : sum + Math.max(0, weight)), 0)

  // Each pass can only add to the short ones, so it settles within one pass per segment.
  for (let pass = 0; pass < weights.length; pass++) {
    const left = room - least * short.size
    const total = weightLeft()
    const before = short.size

    weights.forEach((weight, index) => {
      if (!short.has(index) && (total <= 0 || (Math.max(0, weight) / total) * left < least)) {
        short.add(index)
      }
    })

    if (short.size === before) {
      break
    }
  }

  const left = room - least * short.size
  const total = weightLeft()
  let at = 0

  return weights.map((weight, index) => {
    const exact = short.has(index) || total <= 0 ? least : (Math.max(0, weight) / total) * left
    const x = Math.round(at)

    at += exact

    const end = Math.round(at)

    at += gap

    return { x, width: Math.max(1, end - x) }
  })
}

/** A deploy timed as a whole: one bar, filled as far as its share of the usual time. */
function wholeBarOf(deploy: Deploy, progress: DeployProgress, y: number): string {
  const color = deploy.status === 'completed' ? WHITE : deploy.status === 'failed' ? DANGER : EMBER
  const moving = deploy.status === 'running' && progress.steadyMs > 0 ? `;animation:h-grow ${Math.round(progress.steadyMs)}ms linear both` : ''

  return (
    `<rect x="0" y="${y}" width="${HUD.width}" height="2" fill="#fff" fill-opacity=".14"/>` +
    `<rect x="0" y="${y}" width="${HUD.width}" height="2" fill="${color}" ` +
    `style="transform-box:fill-box;transform-origin:left;--h-from:${fixed(progress.fraction)};--h-to:${RUNNING_CAP};transform:scaleX(${fixed(progress.fraction)})${moving}"/>`
  )
}

/**
 * A deploy followed through its stages: a segment each, white once done
 * (lit as it finishes and cooling, as a step does), ember while it runs and
 * filling toward its usual end, dim until it starts.
 */
function stageStripOf(view: HudView, spans: readonly StageSpan[], progress: DeployProgress, y: number): string {
  const layout = segmentsOf(
    spans.map(span => span.ms),
    HUD.width,
    STAGE_STRIP.gap,
    STAGE_STRIP.least,
  )

  return spans
    .map((span, index) => {
      const { x, width } = layout[index] ?? { x: 0, width: 0 }
      const rect = (rest: string) => `<rect x="${x}" y="${y}" width="${width}" height="2" ${rest}/>`

      if (span.state === 'done') {
        return rect(`class="h-sealed"${span.doneAt === null ? '' : ` style="animation:h-seal 2600ms ease-out ${Math.min(0, span.doneAt - view.now)}ms both"`}`)
      }

      if (span.state === 'ahead') {
        return rect('class="h-dim"')
      }

      // Fills toward the stage's usual end and holds there, until a redraw places it again.
      const isMoving = span.state === 'running' && progress.steadyMs > 0 && span.ms > 0
      const to = isMoving ? Math.min(1, span.filled + progress.steadyMs / span.ms) : span.filled

      return (
        rect('class="h-dim"') +
        rect(
          `fill="${span.state === 'failed' ? DANGER : EMBER}" style="transform-box:fill-box;transform-origin:left;` +
            `--h-from:${fixed(span.filled)};--h-to:${fixed(to)};transform:scaleX(${fixed(span.filled)})` +
            `${isMoving ? `;animation:h-grow ${Math.round(progress.steadyMs)}ms linear both` : ''}"`,
        )
      )
    })
    .join('')
}

/** The running stage, or the one a failed deploy stopped in, under the strip: its place, its name and its usual time. */
function stageRowOf(view: HudView, deploy: Deploy, progress: DeployProgress, y: number): string {
  const stage = deploy.stages[progress.stage]

  if (stage === undefined || deploy.status === 'completed') {
    return ''
  }

  const place = `${progress.stage + 1}/${deploy.stages.length}`
  const labelX = fixed(place.length * 9.5 * ADVANCE + 7)
  const name = esc(stageLabelOf(stage.key))

  if (deploy.status === 'failed') {
    return `<g fill="${DANGER}"><text x="0" y="${y}" class="h-num">${place}</text><text x="${labelX}" y="${y}" font-size="${TITLE_SIZE}">${name}</text></g>`
  }

  const note =
    progress.overMs > 0
      ? `<text x="${HUD.width}" y="${y}" font-size="10" fill="${AMBER}" text-anchor="end">${durationText(progress.overMs)} over usual</text>`
      : `<text x="${HUD.width}" y="${y}" class="h-note" text-anchor="end">usual ${durationText(stage.expectedMs)}</text>`

  return (
    `<text x="0" y="${y}" class="h-num h-breathe" fill="${EMBER}" style="animation-delay:${phase(view.now, 2_400)}">${place}</text>` +
    `<text x="${labelX}" y="${y}" font-size="${TITLE_SIZE}" fill="${WHITE}">${name}</text>` +
    note
  )
}

function deployOf(sheet: Sheet, view: HudView, deploy: Deploy, top: number): { svg: string; height: number } {
  const y = top + 12
  const barY = y + 9
  const label = `<text x="0" y="${y}" class="h-cap">DEPLOY</text><text x="56" y="${y}" font-size="11" fill="${SECOND}">workshop</text>`
  const right = (text: string, color: string) => `<text x="${HUD.width}" y="${y}" font-size="11" fill="${color}" text-anchor="end">${esc(text)}</text>`
  const took = durationText((deploy.endedAt ?? view.now) - deploy.startedAt)
  const progress = progressOf(deploy, view.now)
  const spans = stageSpansOf(deploy, view.now)
  const bar = spans.length > 0 ? stageStripOf(view, spans, progress, barY) : wholeBarOf(deploy, progress, barY)
  const stageRow = stageRowOf(view, deploy, progress, barY + 15)
  const height = stageRow === '' ? 30 : 46

  if (deploy.status === 'completed') {
    return { svg: label + right(`done in ${took}`, WHITE) + bar, height }
  }

  if (deploy.status === 'failed') {
    return { svg: label + right(`failed after ${took}`, DANGER) + bar + stageRow, height }
  }

  const elapsed = Math.max(0, view.now - deploy.startedAt)
  const percent = Math.floor(progress.fraction * 100)
  const onePercent = progress.spanMs / 100
  // Only a deploy timed as a whole can be due and not done; a followed one is given time to go by its running stage.
  const isLate = progress.dueAt <= view.now
  const size = 11
  const cell = CELL.width * size
  const clockX = HUD.width - clockWidth(size) - (isLate ? ADVANCE * size + 2 : 0)
  const percentX = clockX - 18 - cell * 2 - ADVANCE * size
  const digit = (span: number, x: number) =>
    rollerOf(
      sheet,
      {
        count: 10,
        periodMs: onePercent * span,
        value: Math.floor(percent / span) % 10,
        intoMs: elapsed % (onePercent * span),
        isUp: true,
        runMs: progress.steadyMs,
        startMs: 0,
      },
      x,
      y,
      size,
    )

  return {
    svg:
      label +
      live(
        `<g fill="${WHITE}">${digit(10, percentX)}${digit(1, percentX + cell)}` +
          `<text x="${fixed(percentX + cell * 2 + 1)}" y="${y}" font-size="${size}">%</text>` +
          `${deadlineOf(sheet, progress.dueAt, view.now, clockX, y, size)}</g>`,
      ) +
      still(right(`${percent}% · due ${timeOfDay(progress.dueAt)}`, isLate ? AMBER : WHITE)) +
      bar +
      stageRow,
    height,
  }
}

/** How far apart the usage rows are, a row's baseline below its top, and where its bar runs under its words. */
const USAGE = { pitch: 25, lead: 4, barDrop: 7 } as const
/** Where a usage bar turns amber and then red: the Companion panel's own marks. */
const USAGE_WARN = 70
const USAGE_CRIT = 90

/**
 * The plan's usage limits, a row each: the window's name, how much is used
 * and when it starts over, over a bar filled that far. A window whose reset
 * has passed since its reading is drawn as the new window it is, empty, until
 * the next reading says otherwise.
 */
function usageOf(view: HudView, top: number): { svg: string; height: number } {
  const size = 11
  const rows = view.usage.map((window, index) => {
    const y = top + USAGE.lead + index * USAGE.pitch
    const isOver = window.resetsAt !== null && window.resetsAt <= view.now
    const percent = isOver ? 0 : Math.round(window.percent)
    const color = percent >= USAGE_CRIT ? DANGER : percent >= USAGE_WARN ? AMBER : WHITE
    const reset = isOver || window.resetsAt === null ? '' : ` · resets ${resetTextOf(window.resetsAt, view.now)}`
    const room = Math.floor((HUD.width - (String(percent).length + 1 + reset.length) * ADVANCE * size - 12) / (9.5 * (ADVANCE + 0.16)))

    return (
      `<text x="0" y="${y}" class="h-cap">${esc(cut(window.label.toUpperCase(), room))}</text>` +
      `<text x="${HUD.width}" y="${y}" font-size="${size}" text-anchor="end"><tspan fill="${color}">${percent}%</tspan>` +
      (reset === '' ? '' : `<tspan fill="${MUTED}">${esc(reset)}</tspan>`) +
      `</text>` +
      `<rect x="0" y="${y + USAGE.barDrop}" width="${HUD.width}" height="2" fill="#fff" fill-opacity=".14"/>` +
      (percent > 0 ? `<rect x="0" y="${y + USAGE.barDrop}" width="${fixed((HUD.width * percent) / 100)}" height="2" fill="${color}" fill-opacity="${color === WHITE ? 0.78 : 1}"/>` : '')
    )
  })

  return { svg: rows.join(''), height: rows.length * USAGE.pitch }
}

function jobsOf(sheet: Sheet, view: HudView, top: number): { svg: string; height: number } {
  const size = 11
  const rows = view.jobs.slice(0, 2).map((job, index) => {
    const y = top + 12 + index * ROW
    const eta = job.etaMs === null ? '' : ` / ${durationText(job.etaMs)}`
    const etaWidth = eta.length * ADVANCE * size
    const clockX = HUD.width - etaWidth - clockWidth(size)
    const room = Math.floor((clockX - 44 - 8) / (size * ADVANCE))

    return (
      `<text x="0" y="${y}" class="h-cap">JOB</text><text x="44" y="${y}" font-size="${size}" fill="${SECOND}">${esc(cut(job.label, room))}</text>` +
      live(`<g fill="${WHITE}">${clockOf(sheet, true, Math.max(0, view.now - job.startedAt), 0, clockX, y, size)}</g>`) +
      still(`<text x="${fixed(clockX + clockWidth(size))}" y="${y}" font-size="${size}" text-anchor="end">${timeOfDay(job.startedAt)}</text>`) +
      (eta === '' ? '' : `<text x="${HUD.width}" y="${y}" font-size="${size}" fill="${MUTED}" text-anchor="end">${esc(eta)}</text>`)
    )
  })

  return { svg: rows.join(''), height: rows.length * ROW }
}

const STYLE =
  `.h-root{font-family:${FONT};fill:${WHITE};font-variant-numeric:tabular-nums}` +
  `.h-line{fill:none;stroke:#fff;stroke-opacity:.16;stroke-width:1}` +
  `.h-orbit{fill:none;stroke:#fff;stroke-opacity:.42;stroke-width:1;stroke-dasharray:1.5 7.2;animation:h-spin 16s linear infinite}` +
  `.h-check{fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round;color:${MUTED}}` +
  `.h-cap{font-size:9.5px;letter-spacing:.16em;fill:${MUTED}}` +
  `.h-note{font-size:10px;fill:${MUTED}}` +
  `.h-num{font-size:9.5px}` +
  `.h-frame{stroke-opacity:.3;stroke-linecap:square}` +
  `.h-dim{fill:#fff;fill-opacity:.16}.h-sealed{fill:${WHITE};fill-opacity:.78}` +
  // The frame of the head alone: for a window too narrow to show the body, where the rule below swaps the two.
  `.h-brief{display:none}` +
  `.h-roll{animation-timing-function:cubic-bezier(.3,0,.2,1);animation-fill-mode:both}` +
  `.h-roll text{text-anchor:middle}` +
  `.h-breathe{animation:h-breathe 2400ms ease-in-out infinite}` +
  `@keyframes h-spin{to{transform:rotate(360deg)}}` +
  `@keyframes h-breathe{0%,100%{opacity:1}50%{opacity:.35}}` +
  `@keyframes h-fill{from{stroke-dashoffset:var(--h-from)}to{stroke-dashoffset:0}}` +
  `@keyframes h-grow{from{transform:scaleX(var(--h-from))}to{transform:scaleX(var(--h-to))}}` +
  `@keyframes h-in{from{opacity:0}to{opacity:1}}` +
  `@keyframes h-out{from{opacity:1}to{opacity:0}}` +
  `@keyframes h-cool{from{fill:${EMBER};color:${EMBER}}to{fill:${MUTED};color:${MUTED}}}` +
  `@keyframes h-seal{from{fill:${EMBER};fill-opacity:1}to{fill:${WHITE};fill-opacity:.78}}` +
  `@keyframes h-rise{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}` +
  // Media rules read the scene's own box, which is the window.
  `.h-seat{transform:translate(${-(HUD.width + HUD.right)}px,${HUD.top}px)}` +
  `@media (min-width:${SEAT_INSET_FROM}px){.h-seat{transform:translate(${-(HUD.width + HUD.right + APP.rail)}px,${HUD.top}px)}}` +
  `@media (max-width:${BODY_FROM - 1}px){.h-body{display:none}.h-brief{display:inline}}` +
  `@media (max-width:${HEAD_FROM - 1}px){.h-root{display:none}}` +
  `@media (prefers-reduced-motion:reduce){.h-orbit,.h-breathe{animation:none}}`

/** The HUD for one moment: its style rules, and the column as a group placed from its own top left. */
export function hudOf(view: HudView): { style: string; marks: string } {
  if (view.mode === 'off') {
    return { style: '', marks: '' }
  }

  const sheet: Sheet = { keyframes: new Map(), clips: new Map() }
  const mission = view.mission
  const isWorking = view.turnStartedAt !== null
  const isDone = mission !== null && mission.finishedAt !== null
  const eta = mission === null ? null : etaOf(mission)
  const done = mission?.steps.filter(step => step.status === 'done').length ?? 0
  const total = mission?.steps.length ?? 0
  const count = total > 0 ? ` · ${done}/${total}` : ''
  const textX = 58
  const clockY = 37
  const size = 24
  const head: string[] = []
  let arc: { from: number; overMs: number } | null = null
  const caption = (text: string, when = '', color = MUTED) =>
    `<text x="${textX}" y="55" class="h-cap" fill="${color}" ${when}>${esc(text)}</text>`

  if (mission !== null && isDone) {
    head.push(
      `<text x="${textX}" y="${clockY}" font-size="${size}">${durationText((mission.finishedAt ?? view.now) - mission.startedAt)}</text>`,
      caption(`DONE${count}`),
    )
  } else if (mission !== null && eta !== null) {
    const left = eta.at - view.now
    const label = eta.kind === 'stated' ? 'ETA' : 'ETA ≈'
    const elapsed = Math.max(0, view.now - mission.startedAt)

    const over = caption(`OVER${count}`, '', AMBER)

    head.push(
      live(
        deadlineOf(sheet, eta.at, view.now, textX, clockY, size) +
          (left > 0 ? caption(`${label}${count}`, fade(false, left)) + caption(`OVER${count}`, fade(true, left), AMBER) : over),
      ),
      // In a still, the time it is due at: that stays true while the still stands.
      still(
        `<text x="${textX}" y="${clockY}" font-size="${size}" fill="${left > 0 ? WHITE : AMBER}">${timeOfDay(eta.at)}</text>` +
          (left > 0 ? caption(`${label}${count}`) : over),
      ),
    )
    arc = left > 0 ? { from: elapsed / (elapsed + left), overMs: left } : { from: 1, overMs: 0 }
  } else if (mission !== null || isWorking) {
    // Nothing to count down to yet: count up, from the mission's start or the turn's.
    const since = mission?.startedAt ?? view.turnStartedAt ?? view.now

    head.push(
      live(clockOf(sheet, true, Math.max(0, view.now - since), 0, textX, clockY, size) + caption(mission === null ? 'WORKING' : `ELAPSED${count}`)),
      still(
        `<text x="${textX}" y="${clockY}" font-size="${size}">${timeOfDay(since)}</text>` + caption(mission === null ? 'WORKING SINCE' : `STARTED${count}`),
      ),
    )
    arc = total > 0 ? { from: done / total, overMs: 0 } : null
  } else {
    head.push(`<text x="${textX}" y="${clockY - 4}" class="h-cap">READY</text>`)
  }

  const body: string[] = []
  let y = 76
  // The lowest ink so far, which the frame closes under: each section's last baseline and what hangs below it.
  let foot = HEAD_FOOT

  if (view.mode === 'full') {
    if (view.usage.length > 0) {
      const usage = usageOf(view, y)

      body.push(usage.svg)
      y += usage.height
      // The last row's bar is the section's lowest ink.
      foot = y - USAGE.pitch + USAGE.lead + USAGE.barDrop + 2

      // A rule between the limits and the work, when work follows: clear of the last bar, so the two do not read as one doubled line.
      if (mission !== null) {
        body.push(ruleOf(y - 3))
        y += 8
      }
    }

    if (mission !== null && mission.goal !== '') {
      for (const row of wrap(mission.goal, Math.floor(HUD.width / (12 * ADVANCE)), 2)) {
        body.push(`<text x="0" y="${y + 4}" font-size="12" fill="${SECOND}">${esc(row)}</text>`)
        foot = y + 7
        y += 17
      }

      y += 6
    }

    if (mission !== null && mission.steps.length > 0) {
      body.push(stripOf(view, mission.steps, y - 7))
      y += 10

      const steps = stepsOf(view, mission, y)

      body.push(steps.svg)
      y += steps.height
      foot = y - ROW + 4
    }

    if (view.deploy !== null) {
      body.push(ruleOf(y - 6))
      y += 4

      const deploy = deployOf(sheet, view, view.deploy, y)

      body.push(deploy.svg)
      y += deploy.height
      foot = y - 7
    }

    if (view.jobs.length > 0) {
      body.push(ruleOf(y - 2))
      y += 8

      const jobs = jobsOf(sheet, view, y)

      body.push(jobs.svg)
      y += jobs.height
      foot = y - 2
    }
  }

  const brief = frameOf(mission === null && !isWorking ? READY_WIDTH : HEAD_WIDTH, HEAD_FOOT)

  return {
    style: STYLE + [...sheet.keyframes.values()].join(''),
    marks:
      `<defs>${[...sheet.clips.values()].join('')}</defs>` +
      `<g class="h-root">${ringOf(view, arc, isDone)}${head.join('')}` +
      // With a body the frame is the whole column's, and the head's own stands by for a window that hides the body.
      (body.length > 0 ? `<g class="h-brief">${brief}</g><g class="h-body">${frameOf(HUD.width, foot)}${body.join('')}</g>` : brief) +
      `</g>`,
  }
}

/** The whole backdrop for one moment: the linework filling the window, the HUD at fixed size in its corner. */
export function backdropOf(scene: { style: string; marks: string }, hud: { style: string; marks: string }, field: { width: number; height: number }): string {
  return (
    // The viewport-high floor is for a page whose body has no height: there a
    // percent-high svg collapses to the 150px default and crops the HUD away.
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" style="display:block;min-height:100vh">` +
    `<style>${MOTION}${scene.style}${hud.style}</style>` +
    `<rect width="100%" height="100%" fill="#000"/>` +
    `<svg width="100%" height="100%" viewBox="0 0 ${field.width} ${field.height}" preserveAspectRatio="xMidYMid slice">${scene.marks}</svg>` +
    // A nested svg at x=100% has its origin on the window's right edge whatever the
    // window's size, so the column keeps its pixel size; its seat from that edge is a style rule.
    `<svg x="100%" y="0" overflow="visible"><g class="h-seat">${hud.marks}</g></svg>` +
    `</svg>`
  )
}
