/**
 * OpenCode v2 TUI plugin — the persistent TPS meter for `opencode2`.
 *
 * Differences from the v1 TUI entry (src/tui.tsx):
 *
 *   v1 `{ id, tui(api, options, meta) }`   -> v2 `{ id, setup(ctx) }`
 *   v1 `api.slots.register({ slots })`     -> v2 `ctx.ui.slot(claim)`
 *   v1 slot `session_prompt_right`         -> v2 `prompt.footer.status`
 *   v1 `props.session_id` (required)       -> v2 `input.sessionID` (optional)
 *   v1 `api.event.on`                      -> v2 `ctx.data.on`
 *   v1 `api.theme.current.<token>`         -> v2 `ctx.theme`, normalized by
 *                                                `normalizeTheme` into `text.<token>`
 *   v1 `api.lifecycle.onDispose(fn)`       -> v2 return cleanup from `setup`
 *
 * Surfaces beyond v1's single status string: a sidebar panel breaking throughput down per
 * subagent, a full-screen dashboard over the durable ledger, and palette/slash commands.
 *
 * @module v2/tui
 */

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { AGGREGATE_TICK_INTERVAL_MS } from "../constants.js";
import { defaultConfig, loadConfigSync } from "../config.js";
import {
  extremeTpsColor,
  formatCacheHit,
  formatMeterText,
  formatSessionCacheHit,
  speedTier,
} from "../format.js";
import type { Config } from "../types.js";
import {
  aggregateReading,
  collectMeterEntries,
  formatAggregateLine,
  hasSubagentEntries,
  sameIDs,
  SUBAGENT_LINGER_MS,
} from "./family.js";
import { createMeter, METER_EVENT_TYPES, type V2Snapshot } from "./meter.js";
import { createLedger, type V2Ledger } from "./ledger.js";
import type {
  V2Cleanup,
  V2KeymapLayer,
  V2PluginDefinition,
  V2ResolvedTheme,
  V2Rgba,
  V2SessionData,
  V2SlotInput,
  V2Storage,
  V2StoreHandle,
  V2TuiContext,
  V2UnknownEvent,
} from "./types.js";

/**
 * Events that change a session's run status. The sidebar reads the host's status accessor,
 * which is not guaranteed to notify reactively; bumping a revision on these events makes a
 * hidden sidebar re-evaluate immediately, without polling for it while nothing runs.
 */
const STATUS_EVENTS: ReadonlySet<string> = new Set([
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

/** How much the footer meter shows. Cycled by the `/tps` command. */
type DisplayMode = "compact" | "detailed" | "hidden";

const MODE_ORDER: readonly DisplayMode[] = ["compact", "detailed", "hidden"];

/** Route name for the dashboard page. */
const DASHBOARD_ROUTE = "tps";

/** Plugin id the host stamps on plugin routes created through our router. */
const PLUGIN_ID = "opencode-tps-meter";

/** What one generation of the plugin leaves for the next. */
interface Handover {
  readings?: ReadonlyMap<string, V2Snapshot>;
  mode?: DisplayMode;
}

/**
 * Opens the state that outlives a plugin reload.
 *
 * The host restarts EVERY plugin whenever its plugin list changes, and its server restarting or
 * another plugin failing to load is enough to change it. That happens while the user is idle, and
 * left the footer blank until the next reply. `storage.memory` belongs to the host, so what the
 * old generation puts there is still there for the new one.
 */
function openHandover(storage: V2Storage | undefined): V2StoreHandle<Handover> | undefined {
  try {
    const handle = storage?.memory<Handover>("handover.v1", { initial: {} });
    return handle && typeof handle[1] === "function" ? handle : undefined;
  } catch {
    return undefined;
  }
}

function loadTuiConfig(options?: Readonly<Record<string, unknown>>): Config {
  try {
    return loadConfigSync(options as Partial<Config> | undefined);
  } catch {
    return defaultConfig;
  }
}

function tps(value: number): string {
  return value.toFixed(1);
}

function ms(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;
}

/**
 * Normalizes the host theme into the shape the rest of this file renders with.
 *
 * The v2 theme leaf names drifted between releases: early v2 builds exposed
 * `theme.text.default` / `theme.text.subdued` /
 * `theme.text.feedback.<kind>.default`, while current hosts (per
 * `@opencode/theme`'s `ResolvedTheme` type) expose `theme.text.base` /
 * `theme.text.muted` / `theme.text.feedback.<kind>.base`. Resolve the current
 * names first and fall back to the older ones, so the meter is colored on
 * either host. Anything still unresolvable degrades to `undefined` (host
 * default color), never a throw.
 *
 * The theme is read LAZILY through the supplied getter. On the host `ctx.theme` is a live
 * getter over the current token set, so resolving it once at setup time would freeze the
 * meter at whatever theme was active then — a theme switch would not recolor it until the
 * TUI restarted. Reading through the getter keeps every property access reactive, the same
 * way the host's own plugins read `ctx.theme` at render time.
 */
export function normalizeTheme(getTheme: () => V2ResolvedTheme): V2ResolvedTheme {
  interface TextShape {
    base?: V2Rgba; muted?: V2Rgba; default?: V2Rgba; subdued?: V2Rgba;
    feedback?: Partial<
      Record<"error" | "warning" | "success" | "info", { base?: V2Rgba; default?: V2Rgba }>
    >;
  }
  const pick = (...candidates: Array<V2Rgba | undefined>): V2Rgba =>
    candidates.find((c) => c !== undefined) as V2Rgba;

  // Resolved on every access so a host theme change reaches the meter without a TUI restart.
  const resolve = (): V2ResolvedTheme["text"] => {
    const text: TextShape = (getTheme() as { text?: TextShape }).text ?? {};
    const feedback = (kind: "error" | "warning" | "success" | "info"): V2Rgba =>
      pick(text.feedback?.[kind]?.base, text.feedback?.[kind]?.default);
    return {
      default: pick(text.base, text.default),
      subdued: pick(text.muted, text.subdued),
      feedback: {
        error: { default: feedback("error") },
        warning: { default: feedback("warning") },
        success: { default: feedback("success") },
        info: { default: feedback("info") },
      },
    };
  };

  return {
    get text() {
      return resolve();
    },
  };
}

/**
 * Maps a reading onto v2's nested theme tokens.
 * v1's flat `error`/`warning`/`success` moved under `text.feedback.<kind>.default`,
 * and `textMuted` became `text.subdued`.
 */
export function colorForSnapshot(
  theme: V2ResolvedTheme,
  config: Config,
  reading: { readonly active: boolean; readonly instantTps: number }
): V2Rgba | string {
  switch (speedTier(config, reading)) {
    case "idle":
      return theme.text.subdued;
    case "plain":
      return theme.text.default;
    case "slow":
      return theme.text.feedback.error.default;
    case "medium":
      return theme.text.feedback.warning.default;
    case "fast":
      return theme.text.feedback.success.default;
    case "extreme":
      return extremeTpsColor(theme.text.default);
  }
}

const IDLE_READING = { active: false, instantTps: 0 } as const;

interface FamilyMembers {
  readonly rootID: string;
  readonly memberIDs: readonly string[];
  /** Host-reported agent names; members without a usable name are absent. */
  readonly names: ReadonlyMap<string, string>;
}

/**
 * Resolves the selected session's family from the host's session tree.
 *
 * Every host call is guarded and the result is committed only once it is complete, so a
 * drifting beta API degrades to exactly the single-session meter — never to a half-resolved
 * family (a stale root with no members renders a line with no `main`).
 */
function resolveFamily(data: V2SessionData | undefined, sessionID: string): FamilyMembers {
  const solo: FamilyMembers = { rootID: sessionID, memberIDs: [sessionID], names: new Map() };
  if (!data) {
    return solo;
  }
  let rootID: unknown;
  let family: unknown;
  try {
    rootID = data.root(sessionID);
    if (typeof rootID !== "string" || rootID.length === 0) {
      return solo;
    }
    family = data.family(rootID);
  } catch {
    return solo;
  }
  if (!Array.isArray(family)) {
    return solo;
  }
  const memberIDs = [
    ...new Set([
      rootID,
      sessionID,
      ...family.filter((id): id is string => typeof id === "string" && id.length > 0),
    ]),
  ];
  const names = new Map<string, string>();
  for (const id of memberIDs) {
    try {
      const agent = data.get(id)?.agent;
      if (typeof agent === "string" && agent.trim().length > 0) {
        names.set(id, agent);
      }
    } catch {
      // No name for this member; the footer falls back to the snapshot or a short id.
    }
  }
  return { rootID, memberIDs, names };
}

function MeterView(props: {
  input: V2SlotInput;
  theme: V2ResolvedTheme;
  config: Config;
  mode: () => DisplayMode;
  snapshots: () => ReadonlyMap<string, V2Snapshot>;
  /** Session tree for subagent attribution. Absent hosts degrade to single-session display. */
  session?: V2SessionData;
}) {
  // sessionID is optional in v2 — the footer also renders on surfaces with no session.
  const current = createMemo(() => {
    if (props.mode() === "hidden") {
      return undefined;
    }
    const sessionID = props.input.sessionID;
    return sessionID ? props.snapshots().get(sessionID) : undefined;
  });

  /** Which sessions have a reading. Notifies only when that set changes, not per publish. */
  const readingIDs = createMemo(() => [...props.snapshots().keys()], [], { equals: sameIDs });

  /**
   * The selected session's family and agent names.
   *
   * Split from the snapshot-dependent memo below for the same reason as SidebarPanel: the
   * tree and names change rarely, while snapshots change on every publish (up to ~125/s).
   * Re-resolves when a session gains its first reading — a new subagent — or when the
   * host's own session store changes underneath it.
   */
  const family = createMemo<FamilyMembers | undefined>(() => {
    const sessionID = props.input.sessionID;
    if (props.mode() === "hidden" || !sessionID) {
      return undefined;
    }
    readingIDs();
    return resolveFamily(props.session, sessionID);
  });

  /**
   * Heartbeat for the recency filter. A finished subagent must disappear after ~4s, but
   * nothing republishes once every stream is quiet — and a memo whose inputs never change
   * never re-runs. Only the aggregate line depends on time, so the interval runs only while
   * it is on screen, and belongs to this component so unmounting always stops it.
   */
  const [tick, setTick] = createSignal(0);

  /**
   * The family filtered to entries worth showing. Not gated on the selected session having
   * a reading of its own: a root whose first step was a pure tool call has none, and its
   * subagents must still show while they stream.
   */
  const entries = createMemo(() => {
    const members = family();
    if (!members) {
      return [];
    }
    const snaps = props.snapshots();
    const data = props.session;
    tick();
    return collectMeterEntries({
      rootID: members.rootID,
      memberIDs: members.memberIDs,
      snapshots: snaps,
      agentOf: (id) => members.names.get(id) ?? snaps.get(id)?.agent,
      isRunning: data ? (id) => data.status(id) === "running" : undefined,
      now: Date.now(),
      generatingWindowMs: props.config.rollingWindowMs,
    });
  });

  /** The aggregate line, or undefined while no subagent qualifies — then v1 layout applies. */
  const aggregate = createMemo(() => {
    const rows = entries();
    return hasSubagentEntries(rows)
      ? { text: formatAggregateLine(rows), reading: aggregateReading(rows) }
      : undefined;
  });

  const showingAggregate = createMemo(() => aggregate() !== undefined);
  createEffect(() => {
    if (!showingAggregate()) {
      return;
    }
    const heartbeat = setInterval(() => setTick((value) => value + 1), AGGREGATE_TICK_INTERVAL_MS);
    onCleanup(() => clearInterval(heartbeat));
  });

  const line = createMemo(() => {
    const rows = aggregate();
    if (rows !== undefined) {
      return rows.text;
    }
    const snapshot = current();
    if (!snapshot) {
      return "";
    }
    const base = formatMeterText(snapshot, props.config);
    const extra: string[] = [];
    if (props.mode() === "detailed") {
      // Time this turn spent running tools. It is never inside a step's rate window.
      if (snapshot.toolMs > 0) {
        extra.push(`tools ${ms(snapshot.toolMs)}`);
      }
      if (snapshot.ttftMs > 0) {
        extra.push(`ttft ${ms(snapshot.ttftMs)}`);
      }
      if (snapshot.overheadTokens > 0) {
        extra.push(`+${snapshot.overheadTokens} ovh`);
      }
      if (snapshot.interrupted) {
        extra.push("aborted");
      }
    } else if (props.config.showTtft && snapshot.ttftMs > 0) {
      extra.push(`ttft ${ms(snapshot.ttftMs)}`);
    }
    return extra.length > 0 ? `${base} · ${extra.join(" · ")}` : base;
  });

  // Coloured by what the line shows: the aggregate's own state, or the selected session.
  const reading = () => aggregate()?.reading ?? current() ?? IDLE_READING;

  return (
    <Show when={line()} fallback={<box flexShrink={0} />}>
      <box flexDirection="row" flexShrink={0}>
        <text fg={colorForSnapshot(props.theme, props.config, reading())}>{line()}</text>
      </box>
    </Show>
  );
}

interface FamilyRow {
  id: string;
  label: string;
  isRoot: boolean;
  running: boolean;
  tps: number;
  tokens: number;
}

/**
 * Per-subagent throughput, rendered in the session sidebar.
 *
 * v1 had to guess at subagent relationships by comparing session IDs against a heuristically
 * chosen "primary" session (see src/index.ts). v2 exposes the real tree via
 * `ctx.data.session.root` / `.family`, so attribution is exact rather than inferred.
 */
function SidebarPanel(props: {
  input: V2SlotInput;
  ctx: V2TuiContext;
  theme: V2ResolvedTheme;
  snapshots: () => ReadonlyMap<string, V2Snapshot>;
  /** Bumped on host run-status events, so a hidden panel re-checks status without polling. */
  statusRevision: () => number;
}) {
  // Split deliberately: the session tree and each agent's name change rarely, while
  // snapshots change on every token publish (up to ~125/s). Resolving the family inside the
  // snapshot-dependent memo re-ran root/family/get for every row on every publish.
  const family = createMemo<Array<{ id: string; label: string; isRoot: boolean }>>(() => {
    const data = props.ctx.data.session;
    const sessionID = props.input.sessionID;
    if (!data || !sessionID) {
      return [];
    }
    let rootID: string;
    let ids: string[];
    try {
      rootID = data.root(sessionID);
      ids = data.family(rootID) ?? [];
    } catch {
      return [];
    }
    // A solo session is already covered by the footer meter; only show the breakdown
    // once work has actually fanned out.
    if (ids.length <= 1) {
      return [];
    }
    return ids.map((id) => ({
      id,
      label: data.get(id)?.agent ?? (id === rootID ? "main" : id.slice(-6)),
      isRoot: id === rootID,
    }));
  });

  /**
   * Heartbeat for the recency filter. Finished subagents must disappear after ~4s, but
   * nothing republishes once every stream is quiet. The interval exists only while a
   * child can age out on its own: root, the selected session, and running children are
   * retained indefinitely, so they need no timer. A child whose execution settles is
   * picked up by `statusRevision` (bumped on execution events), and token publishes
   * update the rows directly.
   */
  const [tick, setTick] = createSignal(0);

  const rows = createMemo<FamilyRow[]>(() => {
    const members = family();
    if (members.length === 0) {
      return [];
    }
    const data = props.ctx.data.session;
    const snaps = props.snapshots();
    tick();
    props.statusRevision();
    const now = Date.now();
    const visible = members.filter((member) => {
      // The root and the session the user opened always stay. If that session is a
      // finished child, the footer is showing it, so the panel is the only place the
      // root's rate appears.
      if (member.isRoot || member.id === props.input.sessionID) {
        return true;
      }
      // The footer's recency rule, plus a running child that has no reading yet: keep a
      // child while the host reports it working (including a long tool call) or within
      // the linger window after its last token.
      const snapshot = snaps.get(member.id);
      return (
        data?.status(member.id) === "running" ||
        (snapshot !== undefined && now - snapshot.lastActivityAt <= SUBAGENT_LINGER_MS)
      );
    });
    // A solo root is already covered by the footer meter. Hide the panel once no
    // subagent qualifies, rather than leaving a one-row "Throughput" block behind.
    if (!visible.some((member) => !member.isRoot)) {
      return [];
    }
    return visible.map((member) => {
      const snapshot = snaps.get(member.id);
      return {
        ...member,
        running: data?.status(member.id) === "running",
        tps: snapshot ? (snapshot.active ? snapshot.instantTps : snapshot.avgTps) : 0,
        tokens: snapshot?.totalTokens ?? 0,
      };
    });
  });

  const hasExpiringSubagents = createMemo(() =>
    rows().some((row) => !row.isRoot && row.id !== props.input.sessionID && !row.running)
  );
  createEffect(() => {
    if (!hasExpiringSubagents()) {
      return;
    }
    const heartbeat = setInterval(() => setTick((value) => value + 1), AGGREGATE_TICK_INTERVAL_MS);
    onCleanup(() => clearInterval(heartbeat));
  });

  return (
    <Show when={rows().length > 0} fallback={<box flexShrink={0} />}>
      <box flexDirection="column" flexShrink={0}>
        <text fg={props.theme.text.subdued}>Throughput</text>
        <For each={rows()}>
          {(row) => (
            <box flexDirection="row" flexShrink={0}>
              <text fg={row.running ? props.theme.text.default : props.theme.text.subdued}>
                {`${row.isRoot ? ">" : " "} ${row.label} ${tps(row.tps)} t/s ${row.tokens} tok`}
              </text>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}

/**
 * Full-screen dashboard over the durable ledger.
 *
 * Everything here outlives the TUI process and is shared across windows, which is only
 * possible because of `ctx.storage.store`.
 */
function DashboardPage(props: {
  ctx: V2TuiContext;
  ledger: V2Ledger;
  theme: V2ResolvedTheme;
  snapshots: () => ReadonlyMap<string, V2Snapshot>;
  onClose: () => void;
}) {
  // Registered from the page, not the global command layer: a routed page has its own
  // reactive owner, and a binding without `mode` is inactive while a dialog is open — so
  // typing `q` into a dialog does not close the dashboard behind it. It also exists only
  // while the page is mounted, which removes any need for a route check.
  try {
    props.ctx.keymap?.layer(() => ({
      commands: [
        {
          id: "tps.back",
          bind: "escape,q",
          title: "Back",
          description: "Leave the throughput dashboard",
          group: "TPS Meter",
          run: props.onClose,
        },
      ],
    }));
  } catch {
    // Escape is a nicety; the dashboard still renders without it.
  }

  const models = createMemo(() => {
    const data = props.ledger.read();
    return Object.entries(data.models ?? {})
      .map(([key, entry]) => ({
        key,
        entry,
        meanTps: props.ledger.meanTps(key),
      }))
      .sort((a, b) => b.meanTps - a.meanTps);
  });

  // A session that died mid-stream never settles, but its rate has fallen to zero.
  const live = createMemo(() =>
    [...props.snapshots().values()].filter((s) => s.active && s.instantTps > 0)
  );

  const header =
    "model".padEnd(34) +
    "mean".padStart(8) +
    "best".padStart(8) +
    "ttft".padStart(9) +
    "n".padStart(6);

  return (
    <box flexDirection="column" flexGrow={1}>
      <text fg={props.theme.text.default}>Throughput dashboard</text>

      <Show when={live().length > 0}>
        <box flexDirection="column" flexShrink={0}>
          <text fg={props.theme.text.subdued}>Live</text>
          <For each={live()}>
            {(s) => (
              <text fg={props.theme.text.default}>
                {`  ${s.modelKey}  ${tps(s.instantTps)} t/s  avg ${tps(s.avgTps)}  ${s.totalTokens} tok`}
              </text>
            )}
          </For>
        </box>
      </Show>

      <text fg={props.theme.text.subdued}>{header}</text>
      <Show
        when={models().length > 0}
        fallback={<text fg={props.theme.text.subdued}>  no completed steps recorded yet</text>}
      >
        <For each={models()}>
          {(row) => (
            <text fg={props.theme.text.default}>
              {row.key.slice(0, 33).padEnd(34) +
                tps(row.meanTps).padStart(8) +
                tps(row.entry.bestTps).padStart(8) +
                (row.entry.ttftSamples > 0 ? ms(row.entry.meanTtftMs) : "-").padStart(9) +
                String(row.entry.samples).padStart(6)}
            </text>
          )}
        </For>
      </Show>
    </box>
  );
}

/**
 * Registers the plugin's commands.
 *
 * `ctx.keymap.layer` creates a layer owned by the CALLING COMPONENT, so it cannot be invoked
 * from bare `setup` — it needs a reactive owner. Mounting a null-rendering component in the
 * `app` slot is the pattern the host's own built-in plugins use for exactly this.
 */
function CommandLayer(props: {
  ctx: V2TuiContext;
  mode: () => DisplayMode;
  setMode: (next: DisplayMode) => void;
  snapshots: () => ReadonlyMap<string, V2Snapshot>;
  ledger: V2Ledger;
  openDashboard: () => void;
}) {
  /** Stats for the session on screen, or for the latest one where there is no session. */
  const describe = (): string => {
    const readings = props.snapshots();
    const sessionID = props.ctx.ui.router?.current().sessionID;
    const s = sessionID
      ? readings.get(sessionID)
      : [...readings.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
    if (!s) {
      return "No throughput recorded yet.";
    }
    const parts = [`${tps(s.active ? s.instantTps : s.avgTps)} TPS`, `${s.totalTokens} tok`];
    if (s.toolMs > 0) parts.push(`tools ${ms(s.toolMs)}`);
    if (s.ttftMs > 0) parts.push(`ttft ${ms(s.ttftMs)}`);
    if (s.overheadTokens > 0) parts.push(`+${s.overheadTokens} overhead`);
    const cache = formatCacheHit(s);
    if (cache !== null) {
      parts.push(`cache ${cache}`);
    }
    const sessionCache = formatSessionCacheHit(s);
    if (sessionCache !== null) {
      parts.push(`session cache ${sessionCache}`);
    }
    return parts.join(" · ");
  };

  const layer = (): V2KeymapLayer => ({
    mode: "global",
    commands: [
      {
        id: "tps.toggle",
        title: "Throughput meter",
        description: "Open the dashboard, cycle the meter, or show current stats",
        group: "TPS Meter",
        palette: true,
        slash: { name: "tps", arguments: true },
        run: (input?: string) => {
          const arg = (input ?? "").trim().toLowerCase();

          if (arg === "" && props.ctx.ui.router) {
            props.openDashboard();
            return;
          }
          if (arg === "detail" || arg === "details") {
            props.ctx.ui.toast?.show({
              title: "Throughput",
              message: describe(),
              variant: "info",
              duration: 6000,
            });
            return;
          }
          if (arg === "reset") {
            props.ledger.clear();
            props.ctx.ui.toast?.show({
              title: "Throughput",
              message: "Ledger cleared.",
              variant: "success",
            });
            return;
          }
          if (arg === "compact" || arg === "detailed" || arg === "hidden") {
            props.setMode(arg as DisplayMode);
            return;
          }
          const index = MODE_ORDER.indexOf(props.mode());
          props.setMode(MODE_ORDER[(index + 1) % MODE_ORDER.length] as DisplayMode);
        },
      },
    ],
  });

  try {
    props.ctx.keymap?.layer(layer);
  } catch {
    // Command registration is a nicety; the meter matters more.
  }
  return null;
}

/**
 * v2 TUI setup. Returns a cleanup function; v2 calls it on disable, reload, and shutdown.
 */
export function setupTui(ctx: V2TuiContext): V2Cleanup | void {
  const config = loadTuiConfig(ctx.options);
  if (!config.enabled) {
    return;
  }

  const theme = normalizeTheme(() => ctx.theme);
  const ledger = createLedger(ctx.storage);
  let initialCalibration = {};
  try {
    initialCalibration = ledger.calibrations();
  } catch {
    // Start uncalibrated; the meter learns again from the first settled step.
  }
  const handover = openHandover(ctx.storage);
  const meter = createMeter(config, {
    initialSnapshots: handover?.[0].readings,
    onStepSettled: (measurement) => {
      try {
        ledger.record(measurement);
      } catch {
        // A durable-store failure must never interrupt metering.
      }
    },
    initialCalibration,
    onCalibrated: (modelKey, calibration) => {
      try {
        ledger.recordCalibration(modelKey, calibration);
      } catch {
        // Same: persisting calibration is best-effort.
      }
    },
  });
  const [snapshots, setSnapshots] = createSignal(meter.getSnapshots());
  const [statusRevision, setStatusRevision] = createSignal(0);
  const [mode, setMode] = createSignal<DisplayMode>(handover?.[0].mode ?? "compact");
  const disposers: Array<() => void> = [];

  /**
   * Route the dashboard was opened from. A copy, not a reference: `router.current()` is the
   * host's live store object, and its `reconcile` rewrites that object in place when the
   * dashboard route is applied. Passing it through route data lost a plugin page's `data`
   * (the storybook's `story`, the diff viewer's `sessionID`) and a home route's `location`.
   */
  let returnTo: Record<string, unknown> | undefined;

  const openDashboard = (): void => {
    const router = ctx.ui.router;
    if (!router) {
      return;
    }
    const current = router.current();
    if (
      current.type === "plugin" &&
      current.id === PLUGIN_ID &&
      current.name === DASHBOARD_ROUTE
    ) {
      return;
    }
    // Top-level copy is enough: reconcile replaces the store's `data`/`location` reference,
    // it does not mutate the objects they point at.
    returnTo = { ...current };
    router.navigate({ type: "plugin", name: DASHBOARD_ROUTE });
  };

  const closeDashboard = (): void => {
    const destination = returnTo ?? { type: "home" };
    // Drop the copy once it has been used: a stale route must not be restored by a later
    // dashboard open that did not go through `openDashboard`.
    returnTo = undefined;
    ctx.ui.router?.navigate(destination);
  };

  const cleanup = (): void => {
    // Before dispose(), which drops the readings. A second call must not overwrite them with none.
    const readings = meter.getSnapshots();
    try {
      handover?.[1]((draft) => {
        if (readings.size > 0) {
          draft.readings = readings;
        }
        draft.mode = mode();
      });
    } catch {
      // The next generation starts blank, as it would on a host without `storage.memory`.
    }
    for (const dispose of disposers) {
      dispose();
    }
    disposers.length = 0;
    meter.dispose();
    setSnapshots(() => new Map<string, V2Snapshot>());
  };

  // The footer meter is the ONE surface that must exist. It is claimed before any optional
  // surface and outside their guard, so a failure below can never cost us the meter itself.
  // If a required registration throws, the plugin load fails either way; release what was
  // already registered first, or those subscriptions outlive the failed plugin.
  try {
    disposers.push(meter.subscribe((next) => setSnapshots(() => next)));

    for (const type of METER_EVENT_TYPES) {
      disposers.push(
        ctx.data.on(type, (event) => {
          meter.handleEvent(event as unknown as V2UnknownEvent);
          if (STATUS_EVENTS.has(type)) {
            setStatusRevision((value) => value + 1);
          }
        })
      );
    }

    disposers.push(
      ctx.ui.slot({
        // AFTER, not append. The host's own child inside prompt.footer.status is a box with
        // flexGrow:1, and while a turn is running it renders a second flexGrow:1 box holding
        // the spinner and the "esc interrupt" hint. Appending places the meter INSIDE that
        // boundary, after the greedy child, so it collapses to zero width the moment anything
        // runs — thinking, tool calls, or compaction — and only reappears once idle.
        //
        // `after` makes the meter a SIBLING of the status box rather than a child, so the
        // greedy layout cannot reach it, while the box's flexGrow:1 still pushes the meter to
        // the right of the spinner. MeterView's flexShrink={0} holds its width.
        after: "prompt.footer.status",
        render: (input) => (
          <MeterView
            input={input}
            theme={theme}
            config={config}
            mode={mode}
            snapshots={snapshots}
            session={ctx.data.session}
          />
        ),
      })
    );
  } catch (error) {
    cleanup();
    throw error;
  }

  /**
   * Registers an optional surface.
   *
   * These APIs are beta and typed structurally in src/v2/types.ts — presence does not
   * guarantee the signature matches. Previously a throw here aborted `setup`, which the host
   * treats as a failed plugin load: one bad optional call and the user gets NO meter at all,
   * with nothing in the log because TUI plugin failures are silent.
   */
  function optional(label: string, register: () => (() => void) | undefined): void {
    try {
      const dispose = register();
      if (typeof dispose === "function") {
        disposers.push(dispose);
      }
    } catch {
      // Degrade to the footer meter; `label` is retained for future diagnostics.
      void label;
    }
  }

  // Per-subagent breakdown. Only renders when the session actually has a family.
  if (ctx.data.session) {
    optional("sidebar", () =>
      ctx.ui.slot({
        append: "sidebar.content",
        render: (input) => (
          <SidebarPanel
            input={input}
            ctx={ctx}
            theme={theme}
            snapshots={snapshots}
            statusRevision={statusRevision}
          />
        ),
      })
    );
  }

  if (ctx.ui.router) {
    optional("dashboard", () =>
      ctx.ui.router?.register({
        name: DASHBOARD_ROUTE,
        render: () => (
          <DashboardPage
            ctx={ctx}
            ledger={ledger}
            theme={theme}
            snapshots={snapshots}
            onClose={closeDashboard}
          />
        ),
      })
    );
  }

  // Commands need a reactive owner; the `app` slot provides one without drawing anything.
  if (ctx.keymap) {
    optional("commands", () =>
      ctx.ui.slot({
        append: "app",
        render: () => (
          <CommandLayer
            ctx={ctx}
            mode={mode}
            setMode={setMode}
            snapshots={snapshots}
            ledger={ledger}
            openDashboard={openDashboard}
          />
        ),
      })
    );
  }

  return cleanup;
}

/** v2 TUI plugin definition. Structurally what `Plugin.define` from `@opencode-ai/plugin/tui` returns. */
export const v2TuiPlugin: V2PluginDefinition<V2TuiContext> = {
  id: PLUGIN_ID,
  setup: setupTui,
};

export default v2TuiPlugin;
