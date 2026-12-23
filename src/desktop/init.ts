/**
 * OpenCode Desktop half: the live TPS reading in the message box toolbar.
 *
 * Desktop finds it through `plugin.toml` (package export `./gui-experimental`) and runs it in its
 * own script VM: plain ECMAScript and timers, but no Node, DOM or Solid. The meter core is the one
 * the v2 terminal uses; only the drawing is different. The API is experimental and changing, so
 * the parts used here are typed by hand, like `v2/types.ts`.
 *
 * Settings come only from the plugin's `options` in opencode.json, because the VM cannot read
 * `tps-meter.json`.
 *
 * @module desktop/init
 */

import { defaultConfig, mergeConfig } from "../config.js";
import { extremeTpsColor, formatMeterText, speedTier } from "../format.js";
import type { Config } from "../types.js";
import { createMeter, type V2Snapshot } from "../v2/meter.js";
import type { V2UnknownEvent } from "../v2/types.js";

interface Signal<T> {
  Connect(callback: (value: T) => void): unknown;
}

interface View {
  /** The active color scheme is dark. */
  readonly dark: boolean;
  /** Calls `build` again only when `version` changes. */
  Memo(key: string, version: string, build: () => unknown): unknown;
}

interface WindowContext {
  readonly options?: Partial<Config>;
  readonly Disposing: Signal<unknown>;
  /** Its version counts fires. Firing marks what this plugin draws as changed. */
  CreateSignal(): { Fire(): void; Version(): number };
  /** The content of a text field. */
  CreateEditor(): { Blur(): void };
  GetService(name: "Server"): {
    /** Server events whose type starts with `prefix`. */
    OnEvent(prefix: string): Signal<{ type: string; data: Record<string, unknown> }>;
  };
  GetService(name: "Store"): {
    /** One value per session, saved by the app and in memory before setup runs. */
    SessionValue<T>(
      name: string,
      initial: T
    ): { Get(sessionID: string): T; Set(sessionID: string, value: T): void };
  };
  AddSlot(spec: {
    id: string;
    at: "composer.toolbar";
    render: (view: View, props: { sessionId?: string }) => unknown;
  }): unknown;
}

const plugin = require("@opencode/plugin") as {
  defineWindow(setup: (ctx: WindowContext) => void): unknown;
};
const ui = require("@opencode/ui") as {
  text(content: string, props: Record<string, unknown>): unknown;
  /** Shows `content` in a floating tooltip while `trigger` is hovered. */
  tooltip(props: Record<string, unknown>, children: [trigger: unknown, content: unknown]): unknown;
};

const LIGHT_TEXT = { r: 1, g: 1, b: 1 };
const DARK_TEXT = { r: 0, g: 0, b: 0 };

function colorOf(config: Config, reading: V2Snapshot, dark: boolean): string {
  switch (speedTier(config, reading)) {
    case "idle":
      // Not "text-weaker", the shade for hints: it measured 2.3:1 on the toolbar, too faint to read.
      return "text-weak";
    case "plain":
      return "text-base";
    case "slow":
      return "status-danger";
    case "medium":
      return "status-warning";
    case "fast":
      return "status-success";
    case "extreme":
      return extremeTpsColor(dark ? LIGHT_TEXT : DARK_TEXT);
  }
}

module.exports = plugin.defineWindow((ctx) => {
  const config = mergeConfig(ctx.options ?? {}, defaultConfig);
  if (!config.enabled) {
    return;
  }

  const saved = ctx.GetService("Store").SessionValue<V2Snapshot | null>("reading", null);
  const changed = ctx.CreateSignal();
  const meter = createMeter(config, { savedReading: (sessionID) => saved.Get(sessionID) });
  ctx.Disposing.Connect(() => meter.dispose());

  // The app caches the whole composer, and neither a signal nor Contribution.Refresh() makes it
  // rebuild that: the reading then moved only when something else changed there. The redraw a
  // field asks for on Blur() does reach it. This field is never shown, so it has no focus to lose.
  const composer = ctx.CreateEditor();
  /** The chat on screen, and its reading as last drawn. Others must not rebuild the composer. */
  let shown = "";
  let drawn: V2Snapshot | undefined;
  meter.subscribe((readings) => {
    changed.Fire();
    if (readings.get(shown) !== drawn) {
      drawn = readings.get(shown);
      composer.Blur();
    }
  });

  ctx.GetService("Server").OnEvent("session.").Connect(({ type, data }) => {
    // Desktop's events carry no host timestamp, so the meter times them by the local clock.
    meter.handleEvent({ type, data } as V2UnknownEvent);

    // Keep each settled reading, so it is still there after a plugin reload or an app restart.
    if (type === "session.idle" || type.startsWith("session.step.")) {
      const sessionID = String(data?.sessionID);
      const reading = meter.getSnapshots().get(sessionID);
      if (reading && !reading.active) {
        saved.Set(sessionID, reading);
      }
    }
  });

  ctx.AddSlot({
    id: "tps",
    at: "composer.toolbar",
    render: (view, { sessionId }) => {
      shown = sessionId ?? "";
      if (!sessionId) {
        return null;
      }
      return view.Memo(`tps:${sessionId}`, `${changed.Version()}:${view.dark}`, () => {
        const reading = meter.getSnapshots().get(sessionId) ?? saved.Get(sessionId);
        if (!reading) {
          return null;
        }
        // The toolbar has room for the essentials; everything else is in the tooltip. A settled
        // reading already is the average. Desktop also passes `compact`, but sets it on wide
        // windows too, so the text gives way on its own when it does not fit.
        const text = formatMeterText(reading, {
          ...config,
          showInstant: true,
          showAverage: config.showAverage && reading.active,
          showElapsed: false,
          showCacheHit: false,
        });
        const details = formatMeterText(reading, {
          ...config,
          showInstant: true,
          showAverage: true,
          showTotalTokens: true,
          showElapsed: true,
          showCacheHit: true,
        });
        const color = colorOf(config, reading, view.dark);
        return ui.tooltip({ side: "top", label: details, shrink: true }, [
          ui.text(text, { size: 12, tabular: true, truncate: true, shrink: true, color }),
          ui.text(details, { size: 12, tabular: true, noWrap: true }),
        ]);
      });
    },
  });
});
