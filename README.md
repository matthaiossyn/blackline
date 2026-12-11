# Blackline

A black, hairline-drawn look for the Claude desktop app. The backdrop is a small circuit that shows what the session is doing, with a live HUD drawn into it: the plan's usage limits, an ETA, the steps of the task in hand, running background jobs and the progress of a workshop deploy.

## Installing

Blackline is a Claude Code plugin, and this repository is its marketplace:

```
claude plugin marketplace add matthaiossyn/blackline
claude plugin install blackline@blackline
```

It is drawn from the next session the desktop app starts. It needs nothing else: [Claude Companion](#where-the-numbers-come-from) adds each model's weekly limit to the usage rows and the job-watch mod adds the running jobs, where they are installed.

To take a newer version:

```
claude plugin marketplace update blackline
claude plugin update blackline@blackline
```

## What it draws

**The look.** Pure black ground, near-white text at raised contrast, hairline borders, and Claude's ember as the only accent.

**The scene** fills the margins either side of the conversation and fades out behind the words. There are two, switched with `/scene`:

| Scene | |
| --- | --- |
| `relay` | Claude's spark sits low in the left margin with five lanes leaving it, one per kind of work. Every tool call is drawn on its lane and leaves a tick there for the turn, and now and then the lanes are drawn again from the spark, one after another. |
| `traces` | Buses of circuit traces carrying slow signals, white at rest and ember while a turn runs. Nothing in it answers to single calls. |

The lanes of `relay`, nearest the spark first. A lane carries no name at rest; its name shows beside its node while a call has it lit:

| Lane | Calls |
| --- | --- |
| `READ` | Reading and searching: `Read`, `Grep`, `Glob`, tool search, background output |
| `WRITE` | `Edit`, `Write`, notebook edits |
| `EXEC` | `Bash`, `PowerShell`, stopping a shell or task |
| `LINK` | Everything else: connectors, the browser, the web |
| `AGENT` | Subagents, skills, workflows, messages between sessions |

What happens in `relay`, and when:

| Event | Drawing |
| --- | --- |
| A turn starts | The spark's rays are struck one after another and a ring leaves it, and the four brackets about the spark close on it; the rays stay ember and an orbit turns round the spark for as long as the turn runs |
| A tool call | A pulse leaves the spark, runs its lane and lights the node and the lane's name at the end; the lane gains a tick. On a lane that is being drawn again the pulse waits until the line is whole |
| A call fails | Its node and name light red |
| A step of the task list finishes | The five nodes flash white in a run, nearest first |
| A turn ends | The rays cool back to white and the brackets stand off again |
| Every 45 seconds | The lanes give way and are drawn again from the spark, one after another, each behind a lit ember point that trails a fading halo. Every line is drawn at one even pace, so a short lane takes half a second and the longest a second and a half; each sets off and lands softly, sends a ring off its node as it arrives, and dims from a brighter fresh line to the resting hairline. Half a cycle later the three lines of the riser in the right margin are drawn the same way from the foot |

Calls less than 150 ms apart share one pulse. The task list's own calls send none.

**The tally.** Each lane keeps count of the turn: a tick across it for every call it has carried, strung back from its node in fives, so the five lanes read as what kind of work the turn has been. The ticks stay on show when the turn ends and are cleared as the next one starts. A lane holds fifteen; once the busiest has carried more, every tick stands for 2 calls, then 5, 10, 20 and on, the same on every lane. A call that shared another's pulse is counted too, a few seconds later: it is added when the backdrop is next redrawn anyway, not with a redraw of its own. The task list's own calls are no lane's and are not counted.

**The HUD** sits at the top right of the conversation, left of the session panel on a wide window:

| State | Reads |
| --- | --- |
| Nothing running | `READY` |
| A turn with no task list | `WORKING` and the time since the turn began |
| A task list, no step finished yet | `ELAPSED · 0/5` counting up |
| A stated ETA | `ETA · 2/5` counting down, digit by digit |
| No stated ETA, one step finished | `ETA ≈ · 2/5`, from the pace of the finished steps |
| Past the ETA | `OVER · 2/5` in amber, counting up |
| All steps done | `DONE · 5/5` and how long it took |

Under the clock: the goal, then a strip with a segment for each step (white once done, ember while it runs, dim until then), then the steps. A finished step is checked off, with the time it took; the active step is white with its number in ember, and each step still to come carries its number in the whole list. In a list longer than six rows the finished steps fold into one `N done` line, bar the last of them, and the list ends in `+K more`. Running background jobs (from the job-watch mod, when it is installed) are listed beneath with their own clocks. Four corners frame the column and close under its last row.

**Usage.** Under `READY`, and above the goal while a task runs, the plan's limits, a row each: `5-HOUR`, `WEEKLY`, and each model's own weekly limit, such as `FABLE WEEKLY`. A row reads how much of the window is used and when it starts over (`22% · resets 14:00`, `Fri 10:04` within the week, `30/11 09:00` beyond it), over a bar filled that far: white, amber from 70%, red from 90%. A window whose reset has passed reads `0%` until the next reading. The compact HUD leaves them out.

The HUD gives way to the conversation as the window narrows: below 1672 px it keeps only the clock, and below 1388 px it is not drawn.

**Deploy progress.** Running the workshop deploy (`scripts/deploy.ps1`, `scripts/deploy_fast.ps1`, or `npm run deploy…`) adds a `DEPLOY workshop` block to the HUD and a progress row above the prompt (`Workshop deploy · 5/8 Building Next.js`, `51% · ~3m left`). A `-BuildOnly` run is not a deploy and shows nothing.

The deploy is followed through its log: the file its command sends its output to (`> applogs/deploys/deploy.log`, `*>`, `tee`, `Out-File`), or the background task's own output when it is not redirected. The script stamps each phase `[+Ns]` and the Docker builder each step `[build +Ns]`, and those lines mark its eight stages: checking settings, staging source, syncing the build volume, installing packages (skipped on a dependency cache hit), building Next.js, packaging the artifact, uploading to Azure and going live. The HUD draws a strip with a segment per stage, each finished stage as long as it took and each to come as long as it usually takes, so the strip fills as far as the time spent; under it, the running stage with its usual time, amber once it runs long (`1m over usual`).

Each stage's usual time is the median of the finished deploys that ran it. They are read from the logs beside the deploy's own as it starts (the log it overwrites is the last deploy's), and each deploy is added as it finishes; the twelve newest are kept. A stage no deploy has timed takes its share of the configured usual time. The time to go is the rest of the running stage and the usual time of each stage after it, so the bar moves evenly through a stage that keeps to time, jumps ahead when one ends early, and slows in one that runs long. It stops at 97% until the deploy itself reports it finished, then reads `done in 6m`, or `failed after 2m` with the stage it stopped in, for a minute and a half. A deploy whose log holds none of those lines after 45 seconds is timed as a whole, against the median of the last seven.

**The spinner** carries the same figures while a turn runs: `· 2/5 · ~4m left`.

## Moving and still

The desktop app decides whether a backdrop may move. It shows the drawing as a still when it judges that it runs without GPU compositing, when its background animation is turned off, or when the system asks for reduced motion. Where it moves, it moves at the display's own frame rate. Blackline draws for both and the right one shows by itself:

| | Animated | Still |
| --- | --- | --- |
| Clock | Counts down or up | The time of day it is due (`16:20`, `ETA · 2/5`), or the time work started (`WORKING SINCE`) |
| Deploy | Percent and time left, counting; the running stage's segment filling | `50% · due 16:24`, redrawn every few percent and at each new stage |
| A tool call | A pulse along its lane | The lane, node and name lit for six seconds, or until the next call |
| A failed call | Node flashes red | Lane, node and name red for six seconds |
| Lines drawn again | Each line grows frame by frame behind its lit point, 0.7 s after the one before | A redraw as they give way and one every 0.7 s after: each shows the lines so far, the one on its way out with its front lit where the moving drawing would have it, and those still to come missing. A lane a call has lit is lit once its line is whole |
| A turn running | Ember rays that flicker, an orbit that turns, faster ember signals, the brackets closing on the spark | Ember rays and the orbit, at rest, and the brackets closed |
| The turn's tally | Ticks on each lane | The same |
| Usage | Percent used and the time each window resets | The same: a reset is told as a time of day, never a countdown |
| Signals, turn start and end, step run | Drawn | Left out |

**Opening a session.** The backdrop is drawn by the session's own Claude Code, so it shows only while that is running. The app lets a session's Claude Code go after 30 minutes idle and starts it again when the session is next opened; until it is back, the app shows the black ground alone. Blackline asks for its look before anything else at start-up and reads what it draws all at once, so the linework follows within a moment of the session coming back. In the Chat tab there is no Claude Code at all, so a mod's look never reaches it.

A still is redrawn whenever something changes (a call, a step, a new ETA) and once for each line being drawn again, so it stays current; it only cannot move in between. Where the system asks for reduced motion the lines are left whole.

Each redraw costs a blink: the app takes the backdrop down while it paints the new drawing and shows its own ground until then. That ground is the look's card colour, so the look makes it the backdrop's own black: what blinks is the linework and the HUD, for a few frames, and not the whole pane turning a shade lighter. How long depends on what the drawing costs to paint, so the relay keeps its ground to a few registration crosses in the margins, and steps a still every 0.7 s instead of faster: the app applies a still's redraws only a couple of times a second, so redrawing faster would add blinks, not motion.

**If the backdrop stays still on a capable machine.** The app's check for GPU compositing is its own, made when it starts and again when the displays or its GPU process change: it can judge a machine without it even where the graphics card is in use for everything else. The same check makes the app's side panels opaque, so opaque panels and a still backdrop together point to it. Quitting the app fully (from the tray too) and opening it again makes it check afresh. Blackline leaves that decision to the app.

## Where the numbers come from

- **Steps** follow the session's task list (the desktop app's own, or `TodoWrite`), main session only. Step timings are matched by title, so renaming a step restarts its clock.
- **ETA** is the one stated through `report_progress` when there is one, otherwise the average time of the finished steps times the steps left, anchored at the last step change so it counts down smoothly instead of jumping on every redraw.
- **Usage** comes from two places, and the newer reading of each window wins. The session's own Claude Code reports the 5-hour and weekly windows after every turn and whenever one moves a point. Claude Companion, when it runs, answers the whole account's usage on its loopback port (`GET http://127.0.0.1:4517/usage`, or the port in its `config.json`), each model's weekly limit included; Blackline asks it as the session starts and once a minute, and gives up on it after 3 seconds. Blackline never calls the usage service itself, so no session adds to its rate limit. Without the Companion the model rows are left out.
- **`report_progress`** is registered in desktop sessions, where the Claude Companion bridge does not run. It takes `goal`, `now`, `eta_minutes` and `finished`, and answers with the measured pace. In sessions where the bridge is on, its plan is read instead and no second tool appears.

## Commands

| Command | |
| --- | --- |
| `/scene` | Switches between `relay` and `traces`; `/scene relay` or `/scene traces` sets one |
| `/hud` | Cycles the HUD through `full`, `compact` (the clock alone) and `off`; `/hud full`, `/hud compact` or `/hud off` sets one |

Both choices are kept across sessions.

## Settings

| Option | Default | |
| --- | --- | --- |
| `deployMinutes` | `6.5` | The usual deploy time, used until a deploy has been timed. |
| `retraceSeconds` | `45` | How often `relay` draws its lines again. `0` leaves them as they are; anything under 20 counts as 20. |

## Developing

```
claude plugin validate .
claude plugin test .
node scripts/preview.mjs <output folder> [--wide] [--companion]
```

`scripts/preview.mjs` renders every state to a standalone HTML page: the HUD states, and the scene's events caught mid-flight (`turn-start`, `turn-end`, `pulse-read`, `pulse-exec`, `pulse-agent`, `pulse-failed`, `tally`, `tally-long`, `step-done`, `retrace-lanes`, `retrace-riser`, and `traces` for the other scene). A browser animates them, so this is where motion is judged; the app is where the still is. `--wide` drops the window-width rules so the full HUD shows at any preview width. `--companion` draws the usage rows from the running Claude Companion instead of made-up figures.

The code is split so that everything that draws or decides is a pure function with tests; `hooks/register.tsx` alone talks to the engine.

| File | |
| --- | --- |
| `hooks/mission.ts`, `deploy.ts`, `neighbours.ts` | The task in hand, the deploy estimate, and what other mods report |
| `hooks/usage.ts` | The plan's usage: the engine's and the Companion's readings, merged |
| `hooks/channel.ts` | Which lane a tool call belongs to, and the turn's count for each lane |
| `hooks/linework.ts` | Traces, phase-locked timing, and the moving and still layers shared by every drawing |
| `hooks/scene.ts`, `scene-relay.ts`, `scene-traces.ts` | The scenes |
| `hooks/hud.ts` | The HUD, and the backdrop that holds it over a scene |
| `hooks/look.ts` | Colours and type |

Two rules keep a drawing right in the app:

- Anything that moves goes in `live(…)`, and what should stand in its place goes in `still(…)`. A moving mark drawn outside them is stuck at its first frame in a still.
- Every animation is timed from the moment it stands for, not from the redraw: loops through `phase(…)`, one-off events through a negative `animation-delay`. The backdrop is redrawn often, and an animation timed from the redraw would start again each time.

Four more were learned the hard way:

- A dash that moves along a line is stroked in the field's units, not as a hairline. A hairline (`vector-effect:non-scaling-stroke`) measures its dashes in screen pixels, so in a window larger than the field a pulse timed to reach its node stopped part-way up the lane.
- Nothing fills the field. A tiled fill, a mask or a few hundred marks each added 100 to 300 ms to the blink on every redraw; a test holds the relay to that.
- The look's `surface-1` is the backdrop's black. It is what the app shows between two drawings of the backdrop, and one step lighter it flashed the whole pane at every redraw; a test holds the look to that too.
- The HUD is placed in pixels from the window's corner and the scene is scaled to the window, so the two meet at different places in different windows. The scene keeps the top of the right margin clear for it.
