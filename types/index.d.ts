export type StepStatus = 'pending' | 'active' | 'done'

/** One step of the session's task list, with the times that make its pace measurable. */
export type Step = {
  title: string
  status: StepStatus
  /** When the step was first seen active; null for one that went straight from pending to done. */
  startedAt: number | null
  /** When the step was first seen done; cleared if it is reopened. */
  doneAt: number | null
}

/**
 * What this session is delivering and how far along it is. The steps come
 * from the task list tools, the goal and stated ETA from report_progress.
 * Kept across reloads so a hot reload mid-task loses no timings.
 */
export type Mission = {
  /** The session the mission belongs to: a /clear goes on under a new id and starts a new one. */
  sessionId: string
  goal: string
  /** What the model said it is doing right now; empty until it reports. */
  now: string
  steps: Step[]
  startedAt: number
  /** The model's own estimate of when the goal is complete, as a time; null until it states one. */
  etaAt: number | null
  finishedAt: number | null
}

export type DeployStatus = 'running' | 'completed' | 'failed'

/** The stages of the workshop deploy, in the order its log announces them. */
export type DeployStageKey = 'prepare' | 'source' | 'builder' | 'deps' | 'next' | 'package' | 'upload' | 'live'

/** One stage of a deploy: how long it usually takes, and when the deploy's log said it began. */
export type DeployStage = {
  key: DeployStageKey
  /** How long it usually takes once it runs, from the deploys timed before. */
  expectedMs: number
  /** What it usually adds to a deploy that has not reached it: less than `expectedMs` for a stage that is often skipped. */
  aheadMs: number
  /** When it began, from the seconds its log line carries; null until the log reaches it. */
  startedAt: number | null
  /** The log said it was skipped (the dependency cache matched). */
  isSkipped: boolean
}

/** One finished deploy's stages: seconds each took, 0 for one it skipped, absent for one it never had (a build-only run uploads nothing). */
export type StageRun = {
  /** The build it shipped (its BUILD_ID): a log read twice is one run. */
  id: string
  /** When it finished, to keep the newest. */
  at: number
  seconds: Partial<Record<DeployStageKey, number>>
}

/** One workshop deploy, from the shell call that started it to its end. */
export type Deploy = {
  /** The background task the deploy runs as; null for one run in the foreground. */
  taskId: string | null
  startedAt: number
  /** How long it is expected to take, from the deploys timed before it. */
  expectedMs: number
  status: DeployStatus
  endedAt: number | null
  /** Its stages in order, followed in its log; empty when no log can be followed, and the deploy is then timed as a whole against `expectedMs`. */
  stages: DeployStage[]
  /** The files its output may be going to: where its command redirects it, then its background task's output. */
  logs: string[]
}

/** A running background job as the HUD lists it: a coarse copy that changes only when a job starts or ends. */
export type JobLine = {
  id: string
  label: string
  startedAt: number
  /** The ETA its call stated, or null. */
  etaMs: number | null
}

export type HudMode = 'full' | 'compact' | 'off'

/** The kind of work a tool call is; the relay scene draws a trace for each. */
export type Channel = 'read' | 'write' | 'exec' | 'link' | 'agent'

/** The main loop's latest tool call, as the backdrop shows it. */
export type Pulse = {
  channel: Channel
  /** When the call was made. */
  at: number
  /** When the call came back failed; null while it runs and when it succeeded. */
  failedAt: number | null
}

/** How many calls each lane has carried in one turn. */
export type Tally = {
  /** When the turn the counts belong to started; a call of a later turn starts them over. Null for calls made outside any turn. */
  turnAt: number | null
  counts: Record<Channel, number>
}

/**
 * The main loop's calls as the backdrop shows them. One value, so that a call
 * is one write: the backdrop is redrawn at every write, and the pulse and the
 * count kept apart would redraw it twice for each call.
 */
export type Calls = {
  /** The latest call; null once it has been on show long enough. */
  pulse: Pulse | null
  tally: Tally
}

/** The backdrop's drawings: `relay` shows the session's actions, `traces` is the first scene, kept as it was. */
export type SceneName = 'relay' | 'traces'

/** One window of the plan's usage limits, as the HUD draws it. */
export type UsageWindow = {
  /** `five_hour`, `seven_day`, or `model:<name>` for a model's own weekly limit. */
  key: string
  /** As Claude Companion words it: `5-hour`, `Weekly`, `Fable weekly`. */
  label: string
  /** How much of the window is used, 0 to 100. */
  percent: number
  /** When the window starts over; null when the reading did not say. */
  resetsAt: number | null
  /** When the reading was taken, so an older one never replaces a newer. */
  at: number
}

/** The plan's usage limits: the engine's own readings, filled in from Claude Companion's. */
export type Usage = { windows: UsageWindow[] }

declare module 'claude-code' {
  interface PluginState {
    blackline: {
      mission: Shaped<Mission | null>
      deploy: Shaped<Deploy | null>
      jobs: Shaped<JobLine[]>
      /** When the running turn started; null while the session is idle. */
      turnStartedAt: number | null
      /** When the last turn ended; null until one has. */
      turnEndedAt: number | null
      calls: Shaped<Calls>
      usage: Shaped<Usage>
      scene: SceneName
      hudMode: HudMode
      /** Moved on while a deploy runs, so the row above the prompt redraws without redrawing the backdrop. */
      beat: number
      /** Moved on while the scene has a line part-drawn, so a backdrop shown as a still is redrawn with the line further along. */
      frame: number
    }
  }
}
