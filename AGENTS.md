# OpenCode TPS Meter - Project Knowledge Base

**Generated:** 2026-02-03
**Type:** TypeScript/Bun Plugin
**Purpose:** Live tokens-per-second meter for OpenCode AI sessions

---

## OVERVIEW

OpenCode plugin that tracks AI token throughput in real-time. Displays TPS statistics with a rolling window (default 1s) using toast notifications or TUI status bar.

**Stack:** TypeScript 5.x, Bun runtime, dual-format builds (ESM + CJS)

---

## STRUCTURE

```
./
├── src/
│   ├── index.ts          # dual-host module: { id, server (v1), setup (v2) }
│   ├── tui.tsx           # dual-host TUI module: { id, tui (v1), setup (v2) }
│   ├── types.ts          # v1 TypeScript interfaces
│   ├── tracker.ts        # interval-based rate tracking + correctedAverage - shared v1/v2
│   ├── tokenCounter.ts   # Heuristic token counting - shared v1/v2
│   ├── config.ts         # Config loading (env + JSON + v2 inline options) - shared
│   ├── constants.ts      # Shared constants
│   ├── format.ts         # Shared meter text formatting (v1 + v2 render identically)
│   ├── agentName.ts      # v1 message-payload agent name extraction (server + TUI share it)
│   ├── ui.ts             # v1 toast/throttling manager (no v2 equivalent)
│   ├── v2/
│   │   ├── types.ts      # Structural v2 API types (events, contexts, slots, storage)
│   │   ├── dispatch.ts   # routes v2 setup() to TUI or server by context shape
│   │   ├── meter.ts      # v2 session tracking core - drives both v2 entries
│   │   ├── metrics.ts    # calibration + turn decomposition (TTFT, tool time)
│   │   ├── family.ts     # pure multi-session footer aggregation (select/label/format Σ line)
│   │   ├── ledger.ts     # durable per-model rollup via ctx.storage.store
│   │   ├── server.ts     # v2 server entry (no UI; wire-level TTFB hooks)
│   │   └── tui.tsx       # v2 TUI entry: footer meter, sidebar panel, dashboard
│   └── __tests__/        # Integration + E2E + v2 tests
├── build.ts              # Bun build script (dual format, 4 entrypoints)
├── package.json          # ESM/CJS dual exports + /v2 subpaths
└── tsconfig.json         # Strict TypeScript config
```

**v2 loader constraints (verified against `opencode2` beta 17639 — do not regress):**
1. The default export MUST be an object. v2 validates it against an Effect schema and rejects a
   callable with `SchemaError(Expected object at ["default"])`. The old v1 bare-function style
   cannot load on v2. v1 accepts both a bare function and `{ id, server }`, so the object form is
   the only shape that works on both.
2. Entries in v2's `plugins` array are npm package names or local paths — NOT subpaths.
   `"opencode-tps-meter/v2"` is attempted as a package install and fails. The `/v2` exports are
   for programmatic `import` only.
3. **v2 DOES implement the TUI plugin API** — verified in the shipped `opencode2` beta binary, not
   from the repo. Its own built-in TUI plugins use exactly this package's target API:
   `Plugin.define({ id, setup })`, `ctx.ui.slot({ append: "app", render })`, `ctx.data.on(type, fn)`,
   and a returned cleanup function (see `opencode.notifications`, `diff-viewer`).
   CAUTION when researching this: the GitHub `dev` branch has DIVERGED from the shipped beta.
   On `dev`, `packages/cli/src/tui.ts` passes a stub `pluginHost: { async start(){}, async dispose(){} }`
   and `SlotClaim` has zero usages — which would suggest TUI plugins are unimplemented. That is a
   refactor-in-progress, NOT what ships. `dev`'s `packages/cli` declares only a handful of commands
   while the shipped binary has many more. Always verify against the installed binary.
4. Loader entrypoint rule (`packages/opencode/specs/tui-plugins.md`): if a package has an
   `exports` map, the loader resolves `./tui` or `./server` and **never** falls back to
   `exports["."]`; `main` is server-only. Hence this package publishes both `./server` and `./tui`.
   Modules are target-exclusive — a TUI module exporting `server` is rejected, and vice versa.
5. The root export must NOT statically import `@opentui/solid`. Loading it inside the service
   process dies with `Environment variable "OPENTUI_FORCE_WCWIDTH" is already registered`, which
   fails the plugin load. `src/v2/dispatch.ts` therefore lazy-loads the TUI module behind a
   runtime import and dispatches on context shape.
6. NEVER put a `tui: true` boolean on the server plugin definition. Commit `53ad497` did that to
   declare the TUI entrypoint and it broke the plugin outright. The v1-style loader validates a
   module's default export with `readV1Plugin` (`packages/opencode/src/plugin/shared.ts`), which
   treats any `tui` key as a legacy handler and, on a non-function, throws
   `Plugin <spec> has invalid tui export` — aborting the whole load with only an ERROR line in
   `~/.local/share/opencode/log/opencode.log` (`message="failed to load plugin"`) and no meter.
   For registry (npm) packages, TUI discovery is driven by `exports["./tui"]` in `package.json`;
   the boolean is never read. (For local `file://` directories, see 7 below — the loader ignores
   `exports` entirely and resolves by file path.)
   Same reason `./server` must resolve to the dual-host `dist/index.mjs` (`{ id, server, setup }`)
   and NOT the v2-only `dist/v2/server.mjs` (`{ id, setup }`): the loader calls `readV1Plugin(...,
   "server")`, which requires a `server()` function on whatever `./server` points at. The `/v2`
   exports are for programmatic `import` only. Locked in by the "resolves ./server and ./tui to
   modules valid on both plugin loaders" test in `src/__tests__/v2.test.ts`.
7. **Register local builds at `<repo>/dist`, not the repo root.** The installed v2 resolves a
   LOCAL plugin directory by file path — it tries `<dir>/server` then `<dir>/index` for the server
   and `<dir>/tui` for the TUI (adding `.ts/.tsx/.js/.jsx/.mts/.mjs/.cts/.cjs`). It only consults
   `package.json#exports` when the target is an npm package (`target.name` set), so the repo root
   (which has no root `index.*`, only `exports`) is **silently skipped** — no error, no meter.
   `dist/` is the correct target because it contains `index.mjs` (server) and `tui.mjs` (TUI).
   Verified: `opencode.json` `plugin` → `file:///<repo>/opencode-tps-meter/dist` yields
   `"features":{"server":true,"tui":true},"state":{"status":"active"}` from `/api/plugin`.
   `cli.json` `plugins` and `tui.json` `plugin` should use the same `dist` path.

**Dual-host rule:** v1 files must keep working unchanged against `opencode`. v2 lives under `src/v2/`
and shares only runtime-agnostic modules (tracker, tokenCounter, config, constants, format).
Never import `src/ui.ts` or `src/types.ts` event types from v2 code — those are v1-shaped.

---

## WHERE TO LOOK

| Task | Location | Notes |
|------|----------|-------|
| v1 plugin initialization | `src/index.ts` | `.server` member of the default export |
| v1 event handling | `src/index.ts` | message.part.updated, message.updated, session.idle |
| v1 TUI meter | `src/tui.tsx` | `session_prompt_right` slot, `api.event.on` |
| v2 tracking core | `src/v2/meter.ts` | Drives both v2 entries; v2 event vocabulary |
| v2 TUI meter | `src/v2/tui.tsx` | `prompt.footer.status` slot, `ctx.data.on` |
| v2 server entry | `src/v2/server.ts` | `ctx.event.subscribe()` async iterable; no UI surface |
| v2 API types | `src/v2/types.ts` | Hand-written structural types for the beta v2 API |
| TPS calculation | `src/tracker.ts` | Chunks rated over their generation interval (shared v1/v2) |
| Meter text formatting | `src/format.ts` | Shared so v1 and v2 render identically |
| UI display (v1 only) | `src/ui.ts` | Throttled toast updates; no v2 equivalent |
| Token counting | `src/tokenCounter.ts` | Heuristic: chars/4, words/0.75, or chars/3 |
| Configuration | `src/config.ts` | Priority: project → global → env → v2 options |
| Type definitions | `src/types.ts` | v1 interfaces; v2 types live in `src/v2/types.ts` |
| Build output | `dist/` | ESM (.mjs) + CJS (.js) + types (.d.ts) + `dist/v2/` |

---

## CODE MAP

| Symbol | Type | Location | Role |
|--------|------|----------|------|
| `TpsMeterPlugin` | Function | `index.ts` | v1 handler factory, exported as the module's `.server` |
| `createMeter` | Factory | `v2/meter.ts` | v2 session tracking core |
| `collectMeterEntries` | Function | `v2/family.ts` | Selects/orders family sessions for the footer Σ line |
| `formatAggregateLine` | Function | `v2/family.ts` | Renders `TPS Σ… \| main … \| agent … \| +N` |
| `isGenerating` | Function | `v2/family.ts` | `active` + token within the rolling window; decides Σ membership |
| `agentNameFromMessage` | Function | `agentName.ts` | v1 payload agent name; shared by server plugin and TUI |
| `setupTui` | Function | `v2/tui.tsx` | v2 TUI setup; returns cleanup |
| `setupServer` | Function | `v2/server.ts` | v2 server setup; returns cleanup |
| `createTracker` | Factory | `tracker.ts` | Interval-based rate tracker (shared) |
| `createUIManager` | Factory | `ui.ts` | v1 toast display manager with throttling |
| `createTokenizer` | Factory | `tokenCounter.ts` | Heuristic token counter (shared) |
| `formatMeterText` | Function | `format.ts` | Shared meter line rendering |
| `loadConfigSync` | Function | `config.ts` | Config loader (sync), optional overrides |
| `Config` | Interface | `types.ts` | Plugin configuration shape |
| `TPSTracker` | Interface | `types.ts` | Tracker public API |
| `MessageEvent` | Interface | `types.ts` | v1 OpenCode event structure |
| `V2MeterEvent` | Type | `v2/types.ts` | v2 event union the meter consumes |

---

## CONVENTIONS

- **ESM-first**: Source uses `.js` extensions for imports
- **Dual exports**: `dist/index.mjs` (ESM) + `dist/index.js` (CJS)
- **Strict TypeScript**: `strict: true`, `forceConsistentCasingInFileNames`
- **Bun-native**: Uses `bun:test`, `Bun.build()`, `Bun.spawn()`
- **No console logging**: All logging through OpenCode's logger interface
- **Sync config loading**: `loadConfigSync()` - no async config

---

## ANTI-PATTERNS (CRITICAL)

| Pattern | Why Forbidden | Location |
|---------|---------------|----------|
| **`console.*` calls** | TUI log leak during resize. SDK spawns TUI with `stdio: "inherit"` causing console output to bypass TUI redraw | `index.ts`, `config.ts` |
| **Throwing config errors** | Silently ignore invalid configs to prevent TUI corruption | `config.ts` |
| **Direct module.exports** | CJS requires special handling for OpenCode compatibility | `build.ts` |

---

## UNIQUE STYLES

### Dual-Format Build (build.ts)
- ESM build: `format: "esm"`, outputs `.mjs`
- CJS build: `format: "cjs"`, outputs `.js`
- **CRITICAL FIX**: CJS export manually patched to unwrap plugin function:
  ```typescript
  cjsContent.replace(
    /module\.exports = __toCommonJS\(exports_src\);/,
    `module.exports = exports_src.default();`
  );
  ```

### Token Counting Heuristics
- `chars_div_4`: Default, ~75% accuracy for English
- `chars_div_3`: Code-optimized
- `words_div_0_75`: Prose-optimized

### Event Flow (v1)
1. `message.part.updated` → Count delta tokens → Update tracker → Throttled UI update
2. `message.updated` (completed) → Show final stats
3. `session.idle` → Keep latest visible stats (once they had a measurable rate) → cleanup tracker

### Event Flow (v2)
v2 deleted the whole `message.*` family. Mapping:

| v1 | v2 |
|----|----|
| `message.part.delta` (field `text`) | `session.text.delta` |
| `message.part.updated` (reasoning) | `session.reasoning.delta` |
| `message.updated` (completed) | `session.step.ended` (same finish reasons) |
| `message.updated` (`info.tokens`) | `session.usage.updated` |
| `session.idle` | `session.idle` (unchanged) |

Also changed: event envelope `properties` → `data`; slot `session_prompt_right` →
`prompt.footer.status`; slot prop `session_id` (required) → `sessionID` (optional);
theme `current.textMuted` → `text.muted` and `current.error` → `text.feedback.error.base` on
current hosts (early v2 builds used `text.subdued` / `.default`); `normalizeTheme` in
`v2/tui.tsx` maps both onto one shape and reads `ctx.theme` lazily, because the host's theme is a
live getter and a copy taken at setup never follows a theme switch;
`api.event.on` → `ctx.data.on` (TUI) or `ctx.event.subscribe()` async-iterable (server);
`api.lifecycle.onDispose` → return a cleanup fn from `setup`.

No role filtering is needed on v2 — text/reasoning deltas are assistant output by construction.

**Dashboard routing.** `/tps` opens the dashboard through `openDashboard`, which stores a COPY of
`router.current()` to return to: the host reconciles its route store in place, so a reference
loses a plugin page's `data` or a home route's `location`. The host stamps plugin routes with the
plugin `id` (`PLUGIN_ID`), which is how a repeat `/tps` on the dashboard is detected. `escape` /
`q` come from a keymap layer registered inside `DashboardPage`, so they exist only while the page
is mounted and never shadow the host's own Esc (interrupt) elsewhere.

**Clock discipline.** The TUI flushes events in ~10ms batches, so `Date.now()` inside a handler
is FLUSH time and every event in a batch shares it. Use each event's host-stamped `created`
(`eventTime()` in meter.ts). `src/tracker.ts` does all its maths on the timestamps it is given
(host time on v2, local time on v1), so one tracker never mixes clocks; on v1, a fallback that
needs server time uses `info.time.created` → `completed`, both server stamps.
The one deliberate exception is snapshot `lastActivityAt`: consumers age it against their OWN
`Date.now()`, so it is stamped on the local wall clock (`lastTokenWallAt`) on both hosts — never
from event `created` or v1's `info.time.completed`, which a remote service can skew by seconds.

**Rate measurement (do not regress — each rule fixed a live spike).**
1. The host batches output: v2 flushes text/reasoning every ~100ms (live: chunks ~200-300ms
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
5. Tool execution runs between steps, never inside a step's window, so it is never subtracted
   from a rate (`generationTps` equals the step average; `toolMs` is reported on its own).
6. The ledger (`ledger.v2` store key) gets `generationMs` implied by the displayed rate, so its
   per-model means agree with the footer. `ledger` (v1 key) held spike-polluted figures.
7. A step too short to time falls back to tokens over the whole step, from `step.started`'s
   `started` field (the event itself is published late, with the first output).
8. Calibration is a size-weighted ratio of sums (`CALIBRATION_MEMORY_TOKENS`), persisted per
   model in the ledger: tiny tool steps read ~2x (provider counts call framing) and must not
   swing it.
9. A live stream that goes quiet for `STALL_REPUBLISH_MS` is republished with the rate as of
   now, until output resumes or it reaches zero; otherwise a stalled stream holds its last
   speed.

**Cumulative vs per-step.** `session.step.ended.tokens` is a PER-STEP DELTA;
`session.usage.updated.tokens` is a CUMULATIVE SESSION TOTAL that also includes auto-title and
compaction. Never substitute one for the other. Their residual is the hidden-overhead metric,
and it is tracked at SESSION scope (`sessionUsage`) because per-turn state is destroyed on every
step end and idle.

**Multi-session footer.** The footer aggregates the selected session's whole family; selection,
labeling and formatting live in the pure module `src/v2/family.ts` (unit-tested without a
renderer, shared by BOTH hosts via the structural `FamilyReading` type). Root always renders as
`main` when it has a reading — its frozen reading persists exactly as the single-agent meter
always behaved; a root with no reading yet (first step was a pure tool call) simply has no
column, and its streaming children still render.

*Generating* is decided by `isGenerating()`: `active` AND a token within the rolling window
(`config.rollingWindowMs`). Never trust `active` alone — v1 keeps a session active straight
through its own tool calls and the root's wait on its children, a crashed/cancelled session
never leaves it, and `instantTps` is frozen at the last publish. `Σ` sums `instantTps` of every
generating entry, root included: a waiting root drops out on its own, and a root summarising
its children's results counts. Non-generating columns show their frozen average.

Children appear while generating, within `SUBAGENT_LINGER_MS` (4s) of `lastActivityAt`, or
while the host reports them running (v2 `data.session.status(id) === "running"`, v1
`api.state.session.status(id)` busy/retry) — so a subagent inside a long tool call keeps its
column on both hosts. Order: root first, then SPAWN order (`snapshot.startedAt` = first token of
the current RUN; recency ordering was tried and rejected because columns swap as activity
trades, which reads as flicker). The spawn stamp survives tool-call breaks and is cleared on
`session.idle` (and by v2's stale sweep), so a re-dispatched session rejoins at the end.
Same-millisecond spawns tie-break on session id. Capped at 4 entries with `+N` overflow. The
line is coloured by `aggregateReading()` — live while anything generates, at the MEAN per-stream
rate, because the slow/fast thresholds are per-stream figures. Line format:
`TPS Σ 318 | main 63 | explore 91 | …` (note the space after Σ).

Reactivity: family resolution is memoised on the set of sessions that have a reading
(`sameIDs`) — never inside the snapshot-dependent memo, which re-runs up to ~125/s. Nothing
publishes once every stream goes quiet, so a 500ms heartbeat (`AGGREGATE_TICK_INTERVAL_MS`)
re-runs the recency filter; it is owned by the footer component (`createEffect`/`onCleanup`)
and runs only while the aggregate line is on screen. Every host-API access is wrapped, and a
family is committed only once fully resolved — drift degrades to the single-session meter,
never to a broken plugin or a half-resolved line.

Attribution per host:
- **v2**: `ctx.data.session.root/family/get(id)?.agent` — exact, synced.
- **v1**: no family API in events, but the real tree IS available: `session.created`/
  `session.updated` carry `info.parentID`, and `api.state.session.get()` serves the same
  `Session` shape synchronously (`src/tui.tsx: parentOf/walkToRoot/resolveFamily`; one
  resolution memoises roots so shared ancestors are walked once). Agent names ride on message
  payloads only; `src/agentName.ts` extracts them for BOTH the v1 server plugin and the v1 TUI
  so one session never gets two labels — precedence `agent` string, AgentIdentity
  `type`/`name`/`id`, legacy `agentType`, assistant `mode`; parts never carry them. Parent links,
  agent names and spawn stamps are bounded LRUs (`MAX_REMEMBERED_SESSIONS`), since
  `session.updated` fires for every session in the project. Unrelated sessions are excluded
  because their root chain lands elsewhere; with no links at all the meter stays single-session.

**Validate at the v2 event boundary.** Event payloads cross a process boundary from the host,
so `asMeterEvent` rejects anything without a non-empty string `sessionID`, and `toTokenCount`
coerces provider token fields before arithmetic — a non-numeric `tokens.output` would otherwise
turn `output + reasoning` into string concatenation (`"100" + "50"` → `"10050"`) and render a
bogus total. `sweepStaleSessions` drops sessions that go quiet without a terminal event (crash,
cancel, dropped connection produce neither `session.step.ended` nor `session.idle`), reusing the
v1 `MAX_MESSAGE_AGE_MS` / `CLEANUP_INTERVAL_MS` thresholds.

---

## COMMANDS

```bash
# Development
bun install                    # Install dependencies
bun test                       # Run integration + E2E tests
bun run build                  # Build dual-format output

# Build output
# - dist/index.mjs (ESM)
# - dist/index.js (CJS - OpenCode compatible)
# - dist/index.d.ts (TypeScript declarations)
```

---

## NOTES

### Config Loading Priority
1. `.opencode/tps-meter.json` (project-level)
2. `~/.config/opencode/tps-meter.json` (global)
3. Environment variables (`TPS_METER_*`)
4. Inline overrides — v2 plugin `options` from `opencode.json`, passed as `loadConfigSync(overrides)`

Note v2 dropped `tui.json`/`tui.jsonc` entirely (replaced by one global `cli.json`) and renamed
the plugin config key from `plugin` to `plugins`. The plugin's own `tps-meter.json` files are
unaffected.

### Environment Variables
- `TPS_METER_ENABLED` (boolean)
- `TPS_METER_TOAST_FALLBACK` (boolean, default: false; v1 only)
- `TPS_METER_UPDATE_INTERVAL_MS` (number, default: 50)
- `TPS_METER_INITIAL_DISPLAY_DELAY_MS` (number, default: 10)
- `TPS_METER_ROLLING_WINDOW_MS` (number, default: 1000)
- `TPS_METER_MIN_VISIBLE_TPS` (number, default: 0)
- `TPS_METER_SHOW_AVERAGE` / `_SHOW_INSTANT` / `_SHOW_TOTAL_TOKENS` (boolean, default: true)
- `TPS_METER_SHOW_ELAPSED` (boolean, default: false)
- `TPS_METER_SHOW_CACHE_HIT` (boolean, default: true)
- `TPS_METER_SHOW_TTFT` (boolean, default: false; v2 compact footer)
- `TPS_METER_FORMAT` (compact|verbose|minimal; accepted, but no renderer reads it yet)
- `TPS_METER_FALLBACK_HEURISTIC` (chars_div_4|chars_div_3|words_div_0_75)
- `TPS_METER_ENABLE_COLOR_CODING` (boolean, default: false)
- `TPS_METER_SLOW_TPS_THRESHOLD` / `_FAST_TPS_THRESHOLD` (number, default: 10 / 50)
- `TPS_METER_EXTREME_TPS_THRESHOLD` (number, off by default; purple tier, coloured by `extremeTpsColor` in `format.ts`)

### Testing
- Uses `bun:test` (not Jest/Vitest)
- Integration tests simulate full OpenCode event flow
- E2E tests verify module exports and config loading
- Mock OpenCode context required for testing

### Dependencies
- `@opencode-ai/plugin`: Peer dependency (external in build)
- `@opentui/solid` / `solid-js`: **optional peer** dependencies, not bundled. The TUI host supplies
  the renderer and reactive runtime; a nested copy would give the plugin its own reactive graph and
  the meter would render once and then freeze. v2 pins `@opentui/*` to a dated snapshot
  (`0.0.0-20260808-*`), which is why the peer range is `*` rather than a semver range.
- v2 API types are hand-written in `src/v2/types.ts` rather than imported from
  `@opencode-ai/plugin@next`: v1 and v2 types ship under the same package name so both cannot be
  installed at once, and the v2 API is beta and still changing.
- No runtime dependencies: token counting is heuristic (`src/tokenCounter.ts`), calibrated on
  v2 against provider counts.
