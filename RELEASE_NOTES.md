## v0.5.1 — `require()` works again

A fix for code that loads the package with `require()`. Inside OpenCode, 0.5.0 was not affected.

### Fixed

- **`require("opencode-tps-meter")` returns the plugin again.** In 0.5.0 it failed with
  `exports_src is not defined`.

## v0.5.0 — OpenCode Desktop, a purple tier, readings that hold still

The meter now runs in OpenCode Desktop too, very fast output can have a color of its own, and the
reading holds still while tools run.

### Added

- **OpenCode Desktop (experimental).** The message box shows the live speed, average and token
  count, with the cache hit rates on hover. The last reading stays after a reply ends and after
  the app restarts. It is the same package: Desktop asks you to enable it once.
- **A purple tier for very fast output** (#18, @FoolvioAI). Set `extremeTpsThreshold` to the speed
  it should start at.

### Fixed

- **No more red 0.0 while a tool runs.** When the model writes a tool call or waits for the tool,
  the reading holds its average and dims.
- **The footer no longer goes blank between messages.** It could disappear, and the session
  cache rate start over, when OpenCode reloaded its plugins.
- **A long command no longer makes a short step look slow.**
- **The dashboard counts each reply once**, however many terminals are open, and no longer
  lists sessions that died as live.
- **`/tps detail` describes the chat on screen**, not every chat that terminal has seen.
- **Tool time counts tools that run side by side once**, and an aborted reply is marked as such.

### Changed

- **The live speed follows changes twice as fast.** It now averages the last half second instead of
  a full one. For the steadier reading of before, set `rollingWindowMs` to `1000`.
- **A pause in the stream is dimmed instead of red.** Red now only means slow writing.
- **Less work in the background.** The plugin no longer counts text inside OpenCode's server, and
  the package is about half the size.

### Notes

- New config option: `extremeTpsThreshold` (off by default), env `TPS_METER_EXTREME_TPS_THRESHOLD`.
- On Desktop, settings go in the plugin's `options` in the global `opencode.json`.
- The `format` option never changed anything and is gone.

## v0.4.3 — v2 sidebar clears finished subagents

The v2 sidebar Throughput panel now clears finished subagents instead of keeping old rows,
matching the footer.

### Fixed

- **The v2 sidebar drops finished subagents** (#17, @cardin). A child stays in the Throughput
  panel while it is running or for ~4s after its last token, then disappears. The panel hides
  once no subagent qualifies.
- **Running children stay visible through long tool calls** without keeping a timer polling the
  host; finished children age out on their own, and a hidden panel re-checks status when a
  session starts or settles.
- **Opening a finished child keeps main's rate visible.** The selected child and root remain in
  the panel while the footer shows that child.

## v0.4.2 — TTFT in the footer, dashboard escape, cache rounding

Time to first token can now sit in the compact footer, the dashboard closes with Escape, and
the cache hit rate no longer reads 100% before the whole prompt is cached.

### Added

- **Time to first token in the compact footer** (#14, @cardin). Turn it on with
  `showTtft: true` or `TPS_METER_SHOW_TTFT=true` to see `ttft 1.2s` next to the rate on v2.
  Off by default.

### Fixed

- **The dashboard closes with `escape` or `q`** (#13, @cardin) and returns you to where you
  opened it.
- **The cache hit rate no longer rounds up to 100%** (#15, @Karl-Dai). A prompt that isn't
  fully cached reads at most 99%.

### Docs

- README updated with the footer and toast as they appear, the configuration priority, and
  troubleshooting.

### Notes

- New config option: `showTtft` (default `false`), env `TPS_METER_SHOW_TTFT`.
- The `format` option is accepted but does not change the display yet.
- Thanks to @cardin and @Karl-Dai for the contributions.

## v0.4.1 — Accurate TPS, subagent throughput, cache hit rate, theme colors

Throughput readings are now accurate, and the footer gains subagent throughput, the prompt
cache hit rate and live theme colors.

### Accurate throughput

- **No more spikes.** Readings no longer jump to thousands of TPS at the start of a reply, or
  stay that way on a finished subagent.
- **The live rate is right from the start**, instead of beginning at 100 TPS and climbing for
  several seconds on fast models.
- **Averages reflect what actually streamed**, so reasoning the provider doesn't show can no
  longer inflate them.
- **Tool calls count as output** (v2). Text the model writes for a tool call, such as a file
  write or an edit, is part of its rate.
- **Calibration is remembered per model** (v2), so new sessions start with an accurate
  estimate.
- **A stalled stream shows its rate falling** instead of holding its last value.
- **The v1 toast** always shows the main session on its main line and no longer skips
  updates.
- **Dashboard.** `gen` is replaced by `tools`, the time a turn spent running tools.
  Per-model stats start fresh.
- Subagents with the same name get a short id, e.g. `explore(9B5c)`.

### Added

- **Multi-session footer** (#8, @ondrejch). While subagents run, the footer shows each one's
  rate and the total, e.g. `TPS Σ 318 | main 63 | explore 91 | +2`, on v1 and v2.
- **Prompt cache hit rate** (#9, @Anigx). The footer shows `cache N% · session cache N%`: the
  share of the prompt served from cache for the last step and for the session. It also appears
  in the v2 dashboard and the v1 toast.

### Fixed

- **Theme colors on v2** (#10, @dragonish). The meter uses your theme's colors and follows a
  theme switch without a restart.
- **Cache figures after a tool-call-only step** update instead of showing the previous step's
  numbers.

### Notes

- New config option: `showCacheHit` (default `true`), env `TPS_METER_SHOW_CACHE_HIT`.
- Thanks to @ondrejch, @Anigx and @dragonish for the contributions.

## v0.4.0 — OpenCode v2 support (stable)

Promotes `v0.4.0-beta.1` to stable with loader fixes tested end to end on
OpenCode v2: the server reports
`"features":{"server":true,"tui":true},"state":{"status":"active"}` for the
plugin, and the meter renders in the TUI prompt footer. Install with
`opencode-tps-meter@latest`. Everything in the beta.1 notes below carries over.

### 🐞 Fixed since beta.1

- **Removed the `tui: true` flag from the server plugin definition.** The loader
  treats any `tui` key as a legacy handler and throws
  `Plugin <spec> has invalid tui export` on a non-function, aborting the whole
  plugin load with no meter.
- **`./server` resolves to the dual-host `dist/index.mjs` again** (`{ id, server,
  setup }`), the only shape valid on both loaders. The v2-only
  `dist/v2/server.mjs` (`{ id, setup }`) fails the v1 `server()` requirement.
  The `/v2` exports remain for programmatic `import` only.
- **Local `file://` installs must target `<package>/dist`, not the repo root.**
  The v2 resolver handles local directories by file path (`<dir>/server`,
  `<dir>/index`, `<dir>/tui`) and ignores `package.json#exports` there, so the
  repo root (no root `index.*`) is silently skipped. `dist/` contains both
  `index.mjs` (server) and `tui.mjs` (TUI).
- A build-invariants regression test now locks both entrypoints against both
  loaders, including a direct guard on `dist/v2/server.mjs`.

### 📝 Notes

- OpenCode 2.x ships its own per-message `tok/s` readout next to each assistant
  reply. To show only this plugin's meter, set `"tps": false` under `session` in
  `cli.json`. To keep the built-in readout instead, run `/tps hidden`.
- Local installs should register `file:///<path>/opencode-tps-meter/dist` in
  `opencode.json` (`plugin`), `cli.json` (`plugins`), and `tui.json` (`plugin`).

---

## v0.4.0-beta.1 — OpenCode v2 support (beta)

> Released as a **prerelease** on purpose. It targets `opencode2`, which is itself beta and
> whose plugin API is documented as subject to change before 2.0 is stable. v1 support is
> unchanged and unaffected. Install with `opencode-tps-meter@beta`.

The plugin now runs on **both** OpenCode generations from one package. Nothing about v1 behaviour changes.

### ✨ Added

- **OpenCode v2 (`opencode2`) support** — new `opencode-tps-meter/v2` and `opencode-tps-meter/v2/tui` entry points, built on v2's `Plugin.define({ id, setup })` shape.
- **Exact final token totals on v2** — `session.step.ended` carries provider-reported `tokens.output` / `tokens.reasoning`, so the closing figure is no longer a character-count estimate. The heuristic still drives the live rolling rate.
- **Inline plugin options on v2** — values passed via `opencode.json` `plugins[].options` override config files and environment variables.
- **Dual-shaped default entries** — `opencode-tps-meter` and `opencode-tps-meter/tui` carry both the v1 and v2 plugin shapes, so the bare package name works on either host.

### 📈 v2-only metrics and surfaces

- **Self-calibrating tokenizer** — each step compares streamed heuristic tokens against the
  provider's reported count and learns a per-model correction (EWMA, fractional carry, samples
  outside 0.25-4x rejected). The live rate stops being a fixed chars/4 guess.
- **Generation vs end-to-end throughput** — tool execution is bracketed by
  `session.tool.called`/`.success` and subtracted, so dead time no longer dilutes the rate.
- **Time to first token** — measured from `session.execution.started` on the host clock.
- **Hidden overhead** — the residual between cumulative session usage and the sum of per-step
  deltas is exactly the auto-title and compaction spend.
- **Per-subagent sidebar panel** — exact attribution via `ctx.data.session.root`/`.family`,
  replacing v1's session-ID-comparison heuristic.
- **Durable ledger and `/tps` dashboard** — per-model mean/best throughput and mean TTFT,
  persisted through `ctx.storage.store` and live-synced across TUI windows. v1's TUI KV is
  documented as unsupported in v2, so v1 plugins have no durable state at all.
- **Wire-level TTFB** — the server half times provider dispatch to response headers via
  `ctx.session.hook`. Server and TUI are separate processes, so this is exposed to embedders
  via `getWireTimings()` and cannot currently reach the on-screen meter.

### ⚡ Latency

- **Incremental token counting.** Delta counting re-read the entire accumulated response on
  every chunk — O(total) per delta, O(n^2) per response. With the word heuristic that measured
  **10,223ms** to absorb a 186k-character stream (1.7ms of blocking work per delta); it is now
  **12.2ms**, and linear. Counts are proven identical to the batch counter across every
  algorithm, corpus and chunk size, including words split across chunk boundaries. The full
  response text is also no longer retained in memory.
- **Live updates were being dropped.** `publish()` recorded its timestamp on the host event
  clock while the throttle timer compared against `Date.now()`, and a timer whose guard failed
  was discarded without rescheduling — so the meter sat stale until the next delta happened to
  arrive. Measured over 120 deltas at a 10ms cadence: **8 updates, p50 184ms, p95 450ms**. All
  scheduling is now decided on one clock and the timer publishes what is pending rather than
  re-testing its preconditions: **120 updates, p50 15.3ms, p95 18.0ms** — and the p50 is the
  benchmark's own timer granularity, since the publish is synchronous inside `handleEvent`
  (~1ms).
- **v2 display throttle lowered to 8ms** (`V2_UPDATE_INTERVAL_MS`). The host flushes events in
  ~10ms batches, so this is the floor past which publishing more often cannot reveal anything
  new. v1 keeps its 50ms default, which exists for the much more expensive toast path; an
  explicit `updateIntervalMs` still wins on both.
- **Faster smoothing on v2.** The EWMA half-life is now a tracker option. v2 uses 120ms instead
  of 250ms, cutting time-to-90%-of-a-steady-rate from **940ms to 540ms**. v1 is untouched:
  omitting the option behaves exactly as before, and a test asserts it.

### 🐞 Fixed

- **`session.usage.updated` was misused as a per-step total.** It is a cumulative session
  figure that also includes auto-title and compaction tokens, so a long session reported the
  whole-session total as a single step's output.
- **Two clocks were mixed.** Token timestamps came from the host while elapsed came from
  `src/tracker.ts`'s own `Date.now()`. v2 now derives elapsed from host-stamped first/last
  token times.
- **Tool-call steps skipped token accounting**, and overhead was tracked in per-turn state that
  is destroyed on every step end — so it always read zero. Both now session-scoped.

### 🔄 Changed

- `@opentui/solid` and `solid-js` moved from `dependencies` to **optional peer dependencies**. The TUI host supplies the renderer and reactive runtime; a nested copy would give the plugin a separate reactive graph and the meter would render once and then freeze.
- Meter text formatting extracted to `src/format.ts` so both hosts render identical output.
- `loadConfigSync()` accepts an optional overrides argument (backward compatible).

### 📝 Notes on v2

v2 removed the entire `message.*` event family; the meter now consumes `session.text.delta`, `session.reasoning.delta`, `session.step.ended`, `session.usage.updated`, and `session.idle`. Role filtering is gone because text and reasoning deltas are assistant output by construction.

v2 server plugins have no UI surface — no client, no toast API — so on v2 the meter would render exclusively from the TUI entry, and `toastFallback` has no effect.

The v2 TUI plugin API is implemented in the shipped `opencode2` beta: its built-in TUI plugins use
`Plugin.define({ id, setup })` with `ctx.ui.slot` and `ctx.data.on`, which is exactly what this
package's v2 TUI entry targets. TUI plugins are registered in `~/.config/opencode/cli.json` under
`plugins`, and v2 provides a plugin manager dialog (`plugins.list`) for inspecting and toggling them.

**v2 is beta.** Verified loading against `opencode2` beta `0.0.0-beta-17639`.

Two v2 loader constraints drove the final design:
1. The default export must be an **object**. v2 rejects a callable default with
   `SchemaError(Expected object at ["default"])`, so the plugin now exports
   `{ id, server, setup }` — v1 reads `server`, v2 reads `setup`.
2. v2's `plugins` array does not resolve **subpath** specifiers; each string is treated as an npm
   package name or local path. Register the bare package name.

### 📦 Installation

OpenCode v1:

```json
{
  "plugin": ["opencode-tps-meter@latest"]
}
```

OpenCode v2 (note the `plugins` key):

```json
{
  "plugins": ["opencode-tps-meter@latest"]
}
```

### 🔗 Links

- [README](https://github.com/ChiR24/opencode-tps-meter#readme)
- [Full Documentation](https://github.com/ChiR24/opencode-tps-meter/blob/main/README.md)
