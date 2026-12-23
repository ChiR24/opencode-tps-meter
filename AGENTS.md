# OpenCode TPS Meter - Project Knowledge Base

**Purpose:** Live tokens-per-second meter for OpenCode, in the terminal footer and in the OpenCode
Desktop message box. Rolling window, default 0.5s.
**Stack:** TypeScript 5.x, Bun runtime, ESM build with a CommonJS root

---

## WORDING

- **OpenCode** means today's release (npm `@opencode/cli`, command `opencode`). Its code is in
  `src/v2/` and `src/desktop/`; `v2` in a path and `V2…` in a type name mean nothing more than that.
- **Legacy** means OpenCode 1.x (npm `opencode-ai`). Its installer is gone, but many people still
  run it, so the meter keeps working there. Everything about it is under
  [LEGACY OPENCODE](#legacy-opencode). Fix bugs in that code, add nothing to it.
- README, release notes and replies to users say just "OpenCode": no "v1" or "v2", no version
  numbers, and nothing about legacy.

---

## STRUCTURE

```
./
├── src/
│   ├── v2/
│   │   ├── tui.tsx       # terminal: footer meter, sidebar panel, dashboard, /tps
│   │   ├── meter.ts      # session tracking core, drives the terminal and Desktop
│   │   ├── metrics.ts    # calibration + turn decomposition (TTFT, tool time)
│   │   ├── family.ts     # pure multi-session footer aggregation (select/label/format Σ line)
│   │   ├── ledger.ts     # durable per-model rollup via ctx.storage.store
│   │   ├── server.ts     # server entry: registers the package, does nothing
│   │   ├── dispatch.ts   # the root module's setup(): runs the TUI half inside the TUI
│   │   └── types.ts      # hand-written plugin API types (events, contexts, slots, storage)
│   ├── desktop/init.ts   # OpenCode Desktop: live speed in the composer toolbar
│   ├── tracker.ts        # interval-based rate tracking + correctedAverage (shared)
│   ├── tokenCounter.ts   # heuristic token counting (shared)
│   ├── config.ts         # config loading: JSON + env + inline options (shared)
│   ├── constants.ts      # shared constants
│   ├── format.ts         # shared meter text and speed tiers
│   ├── index.ts          # package root: { id, setup } plus the legacy `server`
│   ├── tui.tsx           # TUI module: { id, setup } plus the legacy `tui`
│   ├── types.ts          # Config and tracker types, plus legacy types
│   ├── agentName.ts      # legacy
│   ├── ui.ts             # legacy
│   └── __tests__/
├── bench/                # speed, memory and latency benchmarks
├── build.ts              # Bun build script (ESM entries, CJS root, Desktop bundle)
├── package.json          # exports
└── tsconfig.json         # strict TypeScript config
```

---

## PLUGIN LOADING (do not regress)

1. The default export MUST be an object. OpenCode validates it against an Effect schema and rejects
   a callable with `SchemaError(Expected object at ["default"])`. Legacy accepts `{ id, server }` as
   well as a bare function, so the object form is the only one that works everywhere.
2. Entries in the `plugins` array are npm package names or local paths, NOT subpaths.
   `"opencode-tps-meter/v2"` is attempted as a package install and fails. The `/v2` exports are for
   programmatic `import` only.
3. OpenCode's own built-in TUI plugins use exactly the API this package targets:
   `Plugin.define({ id, setup })`, `ctx.ui.slot({ append: "app", render })`, `ctx.data.on(type, fn)`,
   and a returned cleanup function (see `opencode.notifications`, `diff-viewer`).
4. If a package has an `exports` map, the loader resolves `./tui`, `./server` and
   `./gui-experimental`. Only the server part falls back to `exports["."]`, and only on newer
   builds, so this package publishes them all.
5. The root export must NOT statically import `@opentui/solid`. Loading it inside the service
   process dies with `Environment variable "OPENTUI_FORCE_WCWIDTH" is already registered`, which
   fails the plugin load. `src/v2/dispatch.ts` therefore lazy-loads the TUI module behind a
   runtime import and dispatches on context shape.
6. `./server` must resolve to `dist/index.mjs` and not to `dist/v2/server.mjs`, and the plugin
   definition must never get a `tui: true` boolean: the legacy loader rejects both, see
   [LEGACY OPENCODE](#legacy-opencode). Locked in by the "resolves ./server and ./tui to modules
   valid on both plugin loaders" test in `src/__tests__/v2.test.ts`.
7. **Register local builds at `<repo>/dist`.** Older builds of OpenCode resolve a LOCAL plugin
   directory by file name only (`<dir>/server` then `<dir>/index`, `<dir>/tui`, `<dir>/plugin.toml`)
   and **silently skip** the repo root, which has only `exports`: no error, no meter. Newer builds
   follow the `exports` of a named local package, so there the root works as well. `dist/` works on
   both.
8. One entry in the global `opencode.json` covers the server, TUI and Desktop halves; `cli.json` is
   for plugins with nothing but a TUI part. Verified: `/api/plugin` answers
   `"features":{"server":true,"tui":true,"gui":true},"state":{"status":"active"}`.

**When OpenCode's behaviour is unclear, read its source instead of guessing.** It is public in
anomalyco/opencode; read it at the installed version's tag, because `dev` runs ahead of releases. The
plugin loader is `packages/plugin/src/host.ts`, and Desktop's plugin host is
`packages/desktop/apps/desktop/src/plugin_host`.

---

## OPENCODE DESKTOP (experimental)

One npm package carries both halves. Desktop loads the export `./gui-experimental`, which must name
a `plugin.toml`; for a local directory it looks for `<dir>/plugin.toml`. `build.ts` writes
`dist/plugin.toml` with the version from `package.json`, so never set a version there by hand.
`src/desktop/init.ts` runs in the app's own script VM:

- No Node, DOM or Solid. Import only runtime-agnostic modules; `src/__tests__/desktop.test.ts` runs
  the bundle in a bare context, so a stray Node global fails there. `config.ts` is safe only
  because the bundler drops `loadConfigSync` and its `fs` imports when just `mergeConfig` is used.
- Settings come from `ctx.options` (the entry's `options` in opencode.json). The VM cannot read
  `tps-meter.json`.
- Server events carry no `created` stamp, so the meter falls back to the local clock.
- Desktop reads plugins from the global `opencode.json` only, never from a project's.
- **Redraws.** The app caches the whole composer on a stamp that leaves out a plugin's own signal,
  and in a window plugin `Contribution.Refresh()` does no more than `Fire()`. With either, the
  reading moved only when something else rebuilt the composer: measured in the app, 440ms late on
  average, most updates never drawn, and the tier color missing. What does reach it is the redraw
  that a field's `Blur()` asks for, so `init.ts` blurs one it never shows (2ms). It does so only
  for the chat on screen, because each one rebuilds the composer. `Fire()` is still what
  gives `view.Memo` its new version.
- Third-party plugins get no privileged capability unless the manifest asks for it, and the user
  has to approve the plugin in a dialog. Keep the manifest free of `capabilities`.

---

## WHERE TO LOOK

| Task | Location | Notes |
|------|----------|-------|
| Tracking core | `src/v2/meter.ts` | `METER_EVENT_TYPES` is the one list of events |
| Terminal meter | `src/v2/tui.tsx` | `prompt.footer.status` slot, `ctx.data.on` |
| Desktop meter | `src/desktop/init.ts` | `composer.toolbar` slot, `Server.OnEvent` |
| Server entry | `src/v2/server.ts` | A no-op: nothing can display or reach a meter in the server |
| Speed calculation | `src/tracker.ts` | Chunks rated over their generation interval |
| Text and color tiers | `src/format.ts` | Shared, so every surface reads the same |
| Token counting | `src/tokenCounter.ts` | Heuristic: chars/4, chars/3 or words/0.75 |
| Settings | `src/config.ts` | `ENV_SETTINGS` maps the environment variables |
| Plugin API types | `src/v2/types.ts` | Hand-written, structural |
| Build output | `dist/` | ESM (.mjs), CJS root (.js), types (.d.ts), `plugin.toml` |

| Symbol | Location | Role |
|--------|----------|------|
| `createMeter` | `v2/meter.ts` | Session tracking core |
| `setupTui` | `v2/tui.tsx` | Terminal setup; returns cleanup |
| `collectMeterEntries` | `v2/family.ts` | Selects/orders family sessions for the footer Σ line |
| `formatAggregateLine` | `v2/family.ts` | Renders `TPS Σ… \| main … \| agent … \| +N` |
| `isGenerating` | `v2/family.ts` | `active` + token within the rolling window; decides Σ membership |
| `createTracker` | `tracker.ts` | Interval-based rate tracker |
| `createTokenizer` | `tokenCounter.ts` | Heuristic token counter |
| `formatMeterText` | `format.ts` | The meter line |
| `speedTier` | `format.ts` | Which color tier a reading is in; each surface maps tiers to its theme |
| `loadConfigSync` | `config.ts` | Config loader (sync), optional overrides |

---

## CONVENTIONS

- **ESM-first**: source uses `.js` extensions for imports
- **Strict TypeScript**, **Bun-native** (`bun:test`, `Bun.build()`)
- **Sync config loading**: `loadConfigSync()`, no async config
- **Shared modules stay runtime-agnostic**: tracker, tokenCounter, config, constants, format

| Never | Why |
|-------|-----|
| `console.*` in `src/` | OpenCode spawns the TUI with inherited stdio, so output lands on top of the screen and corrupts it |
| Throwing on a bad config | Same: ignore invalid values silently |
| The bundler's internal names in `build.ts` | They differ between Bun versions, and releases are built with the newest: 0.5.0 shipped with a broken `require()`. The build now loads its own CJS output and fails if that breaks |

---

## EVENTS

| Event | Used for |
|-------|----------|
| `session.text.delta`, `session.reasoning.delta` | Output, always the assistant's: no role filtering needed |
| `session.tool.input.*` | Tool calls the model writes; they count as output |
| `session.step.started` / `.streamed` / `.ended` / `.failed` | Model and agent, end of the stream, the provider's exact counts |
| `session.tool.called` / `.success` / `.failed` | Tool time |
| `session.execution.*` | Turn start (time to first token), aborts |
| `session.usage.updated` | Session total, for the overhead figure |
| `session.idle` | Turn over |

Theme colors come from `text.muted` and `text.feedback.*.base` (early builds used `text.subdued` /
`.default`). `normalizeTheme` in `v2/tui.tsx` maps both onto one shape and reads `ctx.theme` lazily,
because the theme is a live getter and a copy taken at setup never follows a theme switch.

---

## RULES

**Dashboard routing.** `/tps` opens the dashboard through `openDashboard`, which stores a COPY of
`router.current()` to return to: the host reconciles its route store in place, so a reference
loses a plugin page's `data` or a home route's `location`. The host stamps plugin routes with the
plugin `id` (`PLUGIN_ID`), which is how a repeat `/tps` on the dashboard is detected. `escape` /
`q` come from a keymap layer registered inside `DashboardPage`, so they exist only while the page
is mounted and never shadow the host's own Esc (interrupt) elsewhere.

**Clock discipline.** The TUI flushes events in ~10ms batches, so `Date.now()` inside a handler
is FLUSH time and every event in a batch shares it. Use each event's host-stamped `created`
(`eventTime()` in meter.ts). `src/tracker.ts` does all its maths on the timestamps it is given, so
one tracker must never mix clocks. The one deliberate exception is snapshot `lastActivityAt`:
consumers age it against their OWN `Date.now()`, so it is stamped on the local wall clock
(`lastTokenWallAt`), never from an event's `created`, which a remote service can skew by seconds.

**Rate measurement (do not regress: each rule fixed a live spike).**
1. The host batches output: text and reasoning are flushed every ~100ms (live: chunks ~120ms
   apart), and tool-call arguments arrive whole in `session.tool.input.ended`. A chunk's tokens
   were generated over the interval since the previous chunk, and `tracker.recordTokens` rates
   them over exactly that. NEVER rate tool input from `session.tool.input.started`: with
   providers that deliver a call whole, started and ended land ~100ms apart (live: 850 tokens
   read as 8,763 TPS).
2. The opening chunk of a stream is total-only, never rated: it was generated over an interval the
   meter never saw. Dividing it by the ~10ms before the first publish produced 15,900 TPS.
3. Nothing publishes until `tracker.isRateReady()` (>= `MIN_RATE_SPAN_MS` of generation).
4. Never divide provider token counts by the streamed window. The settled average is the streamed
   average, scaled by provider/streamed only inside `[MIN_PROVIDER_RATIO, MAX_PROVIDER_RATIO]`
   (`correctedAverage`). Provider reasoning counts only if reasoning deltas actually streamed
   (`sawReasoning`); hidden reasoning otherwise inflates the rate. If reasoning streamed but the
   provider reports `reasoning: 0`, the count is ambiguous (folded into output, or omitted):
   skip both correction and calibration for that step (live: rates scaled down 40%).
5. A step stays open while its tools run: `session.step.ended` comes only after them, minutes
   later for a long command (older builds ended the step first). The model's stream ends at
   `session.step.streamed`, or on builds without it, at `session.tool.called`. `pauseStream`
   freezes the reading at its average there; left live, it decays to a red 0.0. It does so from
   `session.tool.input.started` too: the call's text usually arrives only once complete (live: up
   to 6.5s later), and any delta makes the reading live again. Tool time never enters a rate, and
   overlapping tools count once in `toolMs`.
6. The ledger (`ledger.v2` store key) gets `generationMs` implied by the displayed rate, so its
   per-model means agree with the footer. The older `ledger` key held spike-polluted figures.
7. A step too short to time falls back to tokens over the time from `step.started`'s `started`
   field (the event itself is published late, with the first output) to the step's LAST OUTPUT.
   Never to the step's end, which includes the tool's run time (rule 5).
8. Calibration is a size-weighted ratio of sums (`CALIBRATION_MEMORY_TOKENS`), persisted per
   model in the ledger: tiny tool steps read ~2x (provider counts call framing) and must not
   swing it.
9. A live stream that goes quiet for `STALL_REPUBLISH_MS` is republished with the rate as of
   now, until output resumes or it reaches zero; otherwise a stalled stream holds its last
   speed. At zero it is dimmed, not red (`speedTier`): silence is not slow writing.
10. Latency. The host sends text on a fixed 100ms timer (`deltaBatchInterval` in its
    `publish-stream-event.ts`), and everything after that takes about 10ms, so the averaging window
    is the only delay left to tune. 500ms was the most accurate on recorded live streams; replay
    real chunks before changing it, because shorter mostly shows noise.

**Cumulative vs per-step.** `session.step.ended.tokens` is a PER-STEP DELTA;
`session.usage.updated.tokens` is a CUMULATIVE SESSION TOTAL that also includes auto-title and
compaction. Never substitute one for the other. Their residual is the hidden-overhead metric,
and it is tracked at SESSION scope (`sessionUsage`) because per-turn state is destroyed on every
step end and idle.

**Multi-session footer.** The footer aggregates the selected session's whole family; selection,
labeling and formatting live in the pure module `src/v2/family.ts` (unit-tested without a
renderer). Root always renders as `main` when it has a reading: its frozen reading persists exactly
as the single-agent meter's does. A root with no reading yet (first step was a pure tool call)
simply has no column, and its streaming children still render. Names come from
`ctx.data.session.root/family/get(id)?.agent`.

*Generating* is decided by `isGenerating()`: `active` AND a token within the rolling window
(`config.rollingWindowMs`). Never trust `active` alone: a crashed or cancelled session never leaves
it, and `instantTps` is frozen at the last publish. `Σ` sums `instantTps` of every generating
entry, root included: a waiting root drops out on its own, and a root summarising its children's
results counts. Non-generating columns show their frozen average.

Children appear while generating, within `SUBAGENT_LINGER_MS` (4s) of `lastActivityAt`, or
while the host reports them running (`data.session.status(id) === "running"`), so a subagent
inside a long tool call keeps its column. Order: root first, then SPAWN order
(`snapshot.startedAt` = first token of the current RUN; recency ordering was tried and rejected
because columns swap as activity trades, which reads as flicker). The spawn stamp survives
tool-call breaks and is cleared on `session.idle` and by the stale sweep, so a re-dispatched
session rejoins at the end. Same-millisecond spawns tie-break on session id. Capped at 4 entries
with `+N` overflow. The line is coloured by `aggregateReading()`: live while anything generates, at
the MEAN per-stream rate, because the slow/fast thresholds are per-stream figures. Line format:
`TPS Σ 318 | main 63 | explore 91 | …` (note the space after Σ).

Reactivity: family resolution is memoised on the set of sessions that have a reading
(`sameIDs`), never inside the snapshot-dependent memo, which re-runs up to ~125/s. Nothing
publishes once every stream goes quiet, so a 500ms heartbeat (`AGGREGATE_TICK_INTERVAL_MS`)
re-runs the recency filter; it is owned by the footer component (`createEffect`/`onCleanup`)
and runs only while the aggregate line is on screen. Every host-API access is wrapped, and a
family is committed only once fully resolved: drift degrades to the single-session meter,
never to a broken plugin or a half-resolved line.

**Validate at the event boundary.** Event payloads cross a process boundary from the host,
so `asMeterEvent` rejects anything without a non-empty string `sessionID`, and `toTokenCount`
coerces provider token fields before arithmetic: a non-numeric `tokens.output` would otherwise
turn `output + reasoning` into string concatenation (`"100" + "50"` → `"10050"`) and render a
bogus total. `sweepStaleSessions` drops sessions that go quiet without a terminal event (crash,
cancel, dropped connection produce neither `session.step.ended` nor `session.idle`), after
`MAX_MESSAGE_AGE_MS`. The last reading survives the sweep.

**Every terminal sees every session.** The server broadcasts all sessions' events to every
client, so two open terminals both settle the same step. The ledger they share counts a step once,
by its assistant message id (`recentSteps`); any new shared rollup needs the same.

**Plugin reloads.** The host cleans up and restarts EVERY plugin whenever its plugin list
changes in any way: its background server restarting, or another plugin failing to load, is
enough. Anything held only in `setupTui` is lost, which showed up as the footer going blank while
idle and the session cache rate starting over. `openHandover` passes the readings and the `/tps`
display mode to the next generation through `ctx.storage.memory`, which the host keeps for the
life of the TUI. New state that must outlive a reload belongs there too.

---

## COMMANDS

```bash
bun install
bun test                 # everything; the first terminal render is slow on a busy machine
bun run typecheck        # and typecheck:bench
bun run build            # writes dist/
bun run bench            # speed, memory, and how fast a reading follows the stream
```

Releases: bump `version` in `package.json`, add a section to `RELEASE_NOTES.md`, merge to `main`, then
publish a GitHub release. `.github/workflows/publish.yml` publishes to npm on that release only.

---

## NOTES

### Settings, weakest first
1. `.opencode/tps-meter.json` (project)
2. `~/.config/opencode/tps-meter.json` (global)
3. Environment variables (`TPS_METER_*`)
4. The plugin entry's `options` in `opencode.json`, passed as `loadConfigSync(overrides)`

- `TPS_METER_ENABLED` (boolean)
- `TPS_METER_UPDATE_INTERVAL_MS` (number; the default of 50 becomes `V2_UPDATE_INTERVAL_MS`, 8, in `meter.ts`)
- `TPS_METER_INITIAL_DISPLAY_DELAY_MS` (number, default: 10)
- `TPS_METER_ROLLING_WINDOW_MS` (number, default: 500)
- `TPS_METER_MIN_VISIBLE_TPS` (number, default: 0)
- `TPS_METER_SHOW_AVERAGE` / `_SHOW_INSTANT` / `_SHOW_TOTAL_TOKENS` (boolean, default: true)
- `TPS_METER_SHOW_ELAPSED` (boolean, default: false)
- `TPS_METER_SHOW_CACHE_HIT` (boolean, default: true)
- `TPS_METER_SHOW_TTFT` (boolean, default: false; terminal footer)
- `TPS_METER_FALLBACK_HEURISTIC` (chars_div_4|chars_div_3|words_div_0_75)
- `TPS_METER_ENABLE_COLOR_CODING` (boolean, default: false)
- `TPS_METER_SLOW_TPS_THRESHOLD` / `_FAST_TPS_THRESHOLD` (number, default: 10 / 50)
- `TPS_METER_EXTREME_TPS_THRESHOLD` (number, off by default; purple tier, coloured by `extremeTpsColor` in `format.ts`)

### Dependencies
- No runtime dependencies: token counting is heuristic, calibrated against provider counts.
- `@opentui/solid` / `solid-js`: **optional peer** dependencies, not bundled. The TUI host supplies
  the renderer and reactive runtime; a nested copy would give the plugin its own reactive graph and
  the meter would render once and then freeze. OpenCode pins `@opentui/*` to dated snapshots, which
  is why the peer range is `*` rather than a semver range.
- Plugin API types are hand-written in `src/v2/types.ts`. The installed `@opencode-ai/plugin` has
  the legacy types.

---

## LEGACY OPENCODE

OpenCode 1.x loads the same package. Its parts are the `server` member of `src/index.ts`, the `tui`
member of `src/tui.tsx`, `src/ui.ts`, `src/agentName.ts` and the event types in `src/types.ts`. Never
import those from `src/v2/` or `src/desktop/`.

- **Loader.** `readV1Plugin` requires a `server()` function on whatever `./server` points at, and
  treats any `tui` key there as a handler: a non-function throws `Plugin <spec> has invalid tui
  export`, which aborts the whole load with only an ERROR line in
  `~/.local/share/opencode/log/opencode.log` and no meter (commit `53ad497` did that). A TUI module
  that exports `server` is rejected, and vice versa.
- **Footer.** `src/tui.tsx` renders in the `session_prompt_right` slot and listens with
  `api.event.on`. It shares the tracker, the formatting and `family.ts`.
- **Toasts.** `src/index.ts` shows the meter as toasts through `createUIManager`, only when
  `toastFallback` (`TPS_METER_TOAST_FALLBACK`) is on; otherwise it does nothing. The setting has no
  effect on today's OpenCode, so the README leaves it out.
- **Events.**

  | Legacy | Today |
  |--------|-------|
  | `message.part.delta` (field `text`) | `session.text.delta` |
  | `message.part.updated` (reasoning) | `session.reasoning.delta` |
  | `message.part.updated` (tool, `pending` / `running`) | `session.tool.input.started` / `.called` |
  | `message.updated` (completed) | `session.step.ended` |
  | `message.updated` (`info.tokens`) | `session.usage.updated` |
  | `session.idle` | `session.idle` |

  Parts carry no role, so only parts of messages known to be the assistant's are counted.
- **Clock.** Chunks have no host timestamp and use local time. A fallback that needs server time uses
  `info.time.created` → `completed`, both server stamps.
- **Active.** A session stays active straight through its own tool calls and the root's wait on its
  children, so `isGenerating()` matters even more here. "Running" is `api.state.session.status(id)`
  busy or retry.
- **Families.** `session.created` / `session.updated` carry `info.parentID`, and
  `api.state.session.get()` serves the same `Session` shape synchronously (`parentOf`, `walkToRoot`,
  `resolveFamily` in `src/tui.tsx`; one resolution memoises roots so shared ancestors are walked
  once). Agent names ride on message payloads only; `agentNameFromMessage` extracts them for the
  server and the TUI alike, so one session never gets two labels. Precedence: `agent` string,
  AgentIdentity `type`/`name`/`id`, `agentType`, assistant `mode`. Parent links, agent names and
  spawn stamps are bounded LRUs (`MAX_REMEMBERED_SESSIONS`), since `session.updated` fires for every
  session in the project. With no links at all the meter stays single-session.
