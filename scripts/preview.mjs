// Renders the backdrop in each of its states to static pages, to look at the
// drawing in a browser without a session:
//
//   node scripts/preview.mjs <output folder> [--wide] [--companion]
//
// then serve the folder and open index.html. `--companion` draws the usage the
// running Claude Companion answers on its default port, read as the mod reads it. Each state is drawn inside a
// script-less sandboxed frame, as the desktop app draws an interactive Svg.
import { mkdirSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { join } from 'node:path'

register('./ts-resolve.mjs', import.meta.url)

const { backdropOf, hudOf } = await import('../hooks/hud.ts')
const { planOf } = await import('../hooks/deploy.ts')
const { FIELD, sceneOf } = await import('../hooks/scene.ts')
const { COMPANION_PORT, windowsFromCompanion } = await import('../hooks/usage.ts')

const out = process.argv[2]

if (out === undefined) {
  console.error('usage: node scripts/preview.mjs <output folder>')
  process.exit(1)
}

const MINUTE = 60_000
// The relay draws its lines again once a cycle. Every state is drawn ten
// seconds into one, when all of them are at rest, bar the two that show a
// line part-drawn.
const RETRACE_MS = 45_000
const REST_AT = 10_000
const now = Math.floor(Date.now() / RETRACE_MS) * RETRACE_MS + REST_AT
/** `now` moved on to `into` milliseconds of the next cycle. */
const cycleAt = into => now - REST_AT + RETRACE_MS + into
const step = (title, status, startedAgo = null, doneAgo = null) => ({
  title,
  status,
  startedAt: startedAgo === null ? null : now - startedAgo,
  doneAt: doneAgo === null ? null : now - doneAgo,
})
const steps = [
  step('Learn the app’s theming and mod surface', 'done', 21 * MINUTE, 14 * MINUTE),
  step('Study Companion and workshop data sources', 'done', 14 * MINUTE, 9 * MINUTE),
  step('Design the theme and HUD layout', 'done', 9 * MINUTE, 3_000),
  step('Build the theme and animated backdrop', 'active', 3_000),
  step('Build the session HUD with ETA and steps', 'pending'),
  step('Add the workshop deploy progress bar', 'pending'),
  step('Test, screenshot and refine', 'pending'),
]
const mission = {
  sessionId: 'preview',
  goal: 'Ship the Blackline theme with a live session HUD for the desktop app',
  now: '',
  steps,
  startedAt: now - 21 * MINUTE,
  etaAt: now + 4 * MINUTE + 32_000,
  finishedAt: null,
}
// A deploy followed through its log, timed as the measured one was: where each
// stage began, in seconds from its start, and how far it has `reached`.
const plan = planOf([], 398_000)
const STAGE_AT = { prepare: 0, source: 6, builder: 15, deps: 36, next: 73, package: 252, upload: 282, live: 358 }
const followed = (startedAgo, reached, over = {}) => ({
  taskId: 'b1',
  startedAt: now - startedAgo,
  expectedMs: 398_000,
  status: 'running',
  endedAt: null,
  logs: ['D:/work/applogs/deploys/deploy.log'],
  stages: plan.map(stage => ({ ...stage, startedAt: STAGE_AT[stage.key] <= reached ? now - startedAgo + STAGE_AT[stage.key] * 1000 : null })),
  ...over,
})
// Building Next.js, 131 s into its usual 179.
const deploy = followed(204_000, STAGE_AT.next)
const jobs = [{ id: 'j1', label: 'Build the release bundle', startedAt: now - 72_000, etaMs: 4 * MINUTE }]
// What the HUD is told, then what the scene alone is told: which drawing, the
// latest tool call, the calls each lane has carried this turn, when the last
// turn ended.
const noCalls = { read: 0, write: 0, exec: 0, link: 0, agent: 0 }
// The plan's limits as the HUD lists them: the 5-hour window resets later today, the weekly ones in four days.
const limit = (key, label, percent, resetsIn) => ({ key, label, percent, resetsAt: now + resetsIn, at: now - 30_000 })
const usage = process.argv.includes('--companion')
  ? (windowsFromCompanion(await (await fetch(`http://127.0.0.1:${COMPANION_PORT}/usage`, { signal: AbortSignal.timeout(3_000) })).json()) ?? [])
  : [limit('five_hour', '5-hour', 22, 3.2 * 60 * MINUTE), limit('seven_day', 'Weekly', 12, 4 * 24 * 60 * MINUTE), limit('model:fable', 'Fable weekly', 4, 4 * 24 * 60 * MINUTE)]
const base = { now, mode: 'full', turnStartedAt: now - 42_000, mission: null, deploy: null, jobs: [], usage, scene: 'relay', pulse: null, tally: noCalls, turnEndedAt: null }
const pulse = (channel, ago, failedAgo = null) => ({ channel, at: now - ago, failedAt: failedAgo === null ? null : now - failedAgo })

const states = {
  ready: { ...base, turnStartedAt: null },
  // Near the limits: amber from 70%, red from 90%; then no readings at all, as before the first one arrives.
  'usage-high': { ...base, turnStartedAt: null, usage: [limit('five_hour', '5-hour', 93, 40 * MINUTE), limit('seven_day', 'Weekly', 74, 2 * 24 * 60 * MINUTE), limit('model:fable', 'Fable weekly', 31, 2 * 24 * 60 * MINUTE)] },
  'usage-none': { ...base, turnStartedAt: null, usage: [] },
  working: base,
  eta: { ...base, mission },
  pace: { ...base, mission: { ...mission, goal: '', etaAt: null } },
  overrun: { ...base, mission: { ...mission, etaAt: now - 95_000 } },
  'eta-ending': { ...base, mission: { ...mission, etaAt: now + 8_000 } },
  done: {
    ...base,
    turnStartedAt: null,
    mission: { ...mission, steps: steps.map(one => ({ ...one, status: 'done', doneAt: one.doneAt ?? now - 2_000 })), etaAt: null, finishedAt: now - 2_000 },
  },
  'long-list': {
    ...base,
    mission: {
      ...mission,
      steps: [...steps.slice(0, 4), ...Array.from({ length: 8 }, (_, index) => step(`Follow-up step number ${index + 1} with a fairly long title`, 'pending'))],
    },
  },
  deploy: { ...base, mission, deploy, jobs },
  // Packaging begun a moment ago: the build's segment lit as it finished, cooling.
  'deploy-stage': { ...base, mission, deploy: followed(254_000, STAGE_AT.package) },
  // The upload 74 s past its usual time.
  'deploy-late': { ...base, mission, deploy: followed(432_000, STAGE_AT.upload) },
  'deploy-done': { ...base, mission, deploy: followed(402_000, STAGE_AT.live, { status: 'completed', endedAt: now - 4_000 }) },
  'deploy-failed': { ...base, mission, deploy: followed(310_000, STAGE_AT.upload, { status: 'failed', endedAt: now - 4_000 }) },
  // A deploy whose log cannot be followed, timed as a whole.
  'deploy-timed': { ...base, mission, deploy: { taskId: 'b1', startedAt: now - 3.4 * MINUTE, expectedMs: 6.5 * MINUTE, status: 'running', endedAt: null, stages: [], logs: [] } },
  compact: { ...base, mode: 'compact', mission },
  off: { ...base, mode: 'off', mission },
  // Moments that pass in a second, drawn part-way through.
  'turn-start': { ...base, turnStartedAt: now - 260 },
  'turn-end': { ...base, turnStartedAt: null, turnEndedAt: now - 300 },
  'pulse-read': { ...base, mission, pulse: pulse('read', 200) },
  'pulse-exec': { ...base, mission, pulse: pulse('exec', 330) },
  'pulse-agent': { ...base, mission, pulse: pulse('agent', 800) },
  'pulse-failed': { ...base, mission, pulse: pulse('link', 2_600, 250) },
  // A turn's calls strung on their lanes, a tick each; then a long turn, where a tick stands for five.
  tally: { ...base, mission, tally: { read: 12, write: 7, exec: 4, link: 0, agent: 1 }, pulse: pulse('write', 2_000) },
  'tally-long': { ...base, mission, tally: { read: 58, write: 31, exec: 22, link: 3, agent: 6 } },
  'step-done': { ...base, mission: { ...mission, steps: steps.map((one, index) => (index === 2 ? { ...one, doneAt: now - 330 } : one)) } },
  // The lanes being drawn again, the third part-way; then the riser, half a cycle on.
  'retrace-lanes': { ...base, mission, now: cycleAt(1_850) },
  'retrace-riser': { ...base, mission, now: cycleAt(RETRACE_MS / 2 + 1_100) },
  traces: { ...base, scene: 'traces', mission },
}

mkdirSync(out, { recursive: true })

const attribute = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const names = Object.keys(states)

// `--wide` drops the rules that fold the HUD away or move its seat by the
// window's width, to read the whole column in a small browser pane.
const isWide = process.argv.includes('--wide')

for (const [name, view] of Object.entries(states)) {
  const stepDoneAt = Math.max(0, ...(view.mission?.steps ?? []).map(one => one.doneAt ?? 0))
  const scene = sceneOf(view.scene, {
    now: view.now,
    isWorking: view.turnStartedAt !== null,
    turnStartedAt: view.turnStartedAt,
    turnEndedAt: view.turnEndedAt,
    pulse: view.pulse,
    tally: view.tally,
    stepDoneAt: stepDoneAt > 0 ? stepDoneAt : null,
    retraceMs: RETRACE_MS,
  })
  const drawn = backdropOf(scene, hudOf(view), FIELD)
  const svg = isWide ? drawn.replace(/@media \((?:max|min)-width:\d+px\)\{[^{}]*\{[^{}]*\}\}/g, '') : drawn
  const frame = `<!doctype html><html style="height:100%"><body style="margin:0;height:100%;background:#000;overflow:hidden">${svg}</body></html>`

  writeFileSync(
    join(out, `${name}.html`),
    `<!doctype html><meta charset="utf-8"><title>${name}</title>` +
      `<body style="margin:0;background:#000"><iframe sandbox srcdoc="${attribute(frame)}" ` +
      `style="position:fixed;inset:0;width:100vw;height:100vh;border:0"></iframe></body>`,
  )
  console.log(`${name}: ${svg.length} characters`)
}

writeFileSync(
  join(out, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Blackline states</title>` +
    `<body style="background:#000;color:#ccc;font:14px ui-monospace,monospace;padding:24px">` +
    names.map(name => `<p><a style="color:#e8845c" href="${name}.html">${name}</a></p>`).join('') +
    `</body>`,
)
