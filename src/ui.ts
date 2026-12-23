/**
 * The v1 toast display: throttled live updates, and one final toast per message.
 *
 * @module ui
 */

import {
  DEFAULT_TOAST_DURATION_MS,
  FINAL_STATS_DURATION_MS,
  MIN_TOAST_INTERVAL_MS,
} from "./constants.js";
import { cacheHitRatio, formatCachePercent, formatElapsedTime, formatNumber } from "./format.js";
import type {
  AgentDisplayState,
  Config,
  DisplayState,
  OpenCodeClient,
  TokenCacheInfo,
  UIManager,
} from "./types.js";

type ToastVariant = "info" | "success" | "warning" | "error";

/** Some hosts return a promise from their toast calls. A failed toast must not go unhandled. */
function ignoreRejection(result: unknown): void {
  if (typeof (result as { catch?: unknown } | undefined)?.catch === "function") {
    void (result as Promise<unknown>).catch(() => {});
  }
}

export function createUIManager(client: OpenCodeClient, config: Config): UIManager {
  const toastIntervalMs = Math.max(MIN_TOAST_INTERVAL_MS, config.updateIntervalMs * 2);
  const toastDurationMs = Math.max(DEFAULT_TOAST_DURATION_MS, toastIntervalMs * 20);

  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFlushAt = 0;
  let lastToastAt = 0;
  let lastToastMessage = "";
  let pendingState: DisplayState | null = null;

  /** The figures shared by the main line and the agent lines, by what the config shows. */
  function formatFigures(
    state: { instantTps: number; avgTps: number; totalTokens: number; elapsedMs: number },
    prefix: string
  ): string[] {
    const parts: string[] = [];
    const rates: string[] = [];
    if (config.showInstant) {
      rates.push(`${prefix}${state.instantTps.toFixed(1)}`);
    }
    if (config.showAverage) {
      rates.push(`(avg ${state.avgTps.toFixed(1)})`);
    }
    if (rates.length > 0) {
      parts.push(rates.join(" "));
    }
    if (config.showTotalTokens) {
      parts.push(`tokens: ${formatNumber(state.totalTokens)}`);
    }
    if (config.showElapsed) {
      parts.push(formatElapsedTime(state.elapsedMs));
    }
    return parts;
  }

  function formatPrimaryLine(state: DisplayState): string {
    const parts = formatFigures(state, "TPS: ");
    const { cache } = state;
    const ratio =
      config.showCacheHit && cache
        ? cacheHitRatio({
            cacheReadTokens: cache.read,
            cacheWriteTokens: cache.write,
            inputTokens: cache.input,
          })
        : null;
    if (ratio !== null) {
      parts.push(`cache: ${formatCachePercent(ratio)}`);
    }
    return parts.length > 0 ? parts.join(" | ") : "TPS meter";
  }

  /** The main line while the main session has output, then one line per active agent. */
  function formatDisplay(state: DisplayState): string {
    const lines = state.totalTokens > 0 ? [formatPrimaryLine(state)] : [];
    for (const agent of state.agents ?? []) {
      if (agent.totalTokens > 0) {
        lines.push(`${agent.label} ${formatFigures(agent, "").join(" | ")}`.trim());
      }
    }
    return lines.length > 0 ? lines.join("\n") : "TPS meter (idle)";
  }

  function variantFor(instantTps: number): ToastVariant {
    if (!config.enableColorCoding) {
      return "info";
    }
    if (instantTps < config.slowTpsThreshold) {
      return "error";
    }
    return instantTps > config.fastTpsThreshold ? "success" : "warning";
  }

  /** Shows a toast through the first method the host has. Returns whether one worked. */
  function toast(message: string, variant: ToastVariant, duration: number): boolean {
    const body = { title: "TPS Meter", message, variant, duration };
    const methods = [
      client.tui?.showToast && (() => client.tui?.showToast?.({ body })),
      client.tui?.publish &&
        (() => client.tui?.publish?.({ body: { type: "tui.toast.show", properties: body } })),
      // The oldest API has only these two variants, so color coding is lost here.
      typeof client.toast?.success === "function" &&
        typeof client.toast.info === "function" &&
        (() => client.toast?.[variant === "success" ? "success" : "info"](message, { duration })),
    ];
    for (const method of methods) {
      if (!method) {
        continue;
      }
      try {
        ignoreRejection(method());
        return true;
      } catch {
        // Fall through to the next method.
      }
    }
    return false;
  }

  /** Shows a live update. Returns how long it still has to wait, or 0 once handled. */
  function showLive(state: DisplayState): number {
    const message = formatDisplay(state);
    if (message === lastToastMessage) {
      return 0;
    }
    const now = Date.now();
    const waitMs = toastIntervalMs - (now - lastToastAt);
    if (waitMs > 0) {
      return waitMs;
    }
    // Coloured by the main session, or by the fastest agent while only agents are running.
    const agents = state.totalTokens === 0 ? (state.agents ?? []) : [];
    const speed = agents.reduce((max, agent) => Math.max(max, agent.instantTps), state.instantTps);
    if (toast(message, variantFor(speed), toastDurationMs)) {
      lastToastAt = now;
      lastToastMessage = message;
    }
    return 0;
  }

  function flushPendingUpdate(): void {
    if (!pendingState) {
      return;
    }
    const waitMs = showLive(pendingState);
    if (waitMs > 0) {
      // Throttled, not superseded: keep the update and show it once the interval allows.
      // Dropping it lost the last update before a stream went quiet, leaving the toast stale.
      scheduleFlush(waitMs);
      return;
    }
    pendingState = null;
  }

  function scheduleFlush(delayMs: number): void {
    flushTimer ??= setTimeout(() => {
      flushTimer = null;
      lastFlushAt = Date.now();
      flushPendingUpdate();
    }, delayMs);
  }

  function cancelPendingUpdate(): void {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingState = null;
  }

  return {
    updateDisplay(
      instantTps: number,
      avgTps: number,
      totalTokens: number,
      elapsedMs: number,
      agents?: AgentDisplayState[]
    ): void {
      pendingState = { instantTps, avgTps, totalTokens, elapsedMs, agents };
      scheduleFlush(Math.max(0, config.updateIntervalMs - (Date.now() - lastFlushAt)));
    },

    showFinalStats(
      totalTokens: number,
      avgTps: number,
      elapsedMs: number,
      cache?: TokenCacheInfo
    ): void {
      // The final figures supersede any live update still waiting on the throttle; showing
      // it first would only flash a stale reading, and a deferred one would replace these.
      cancelPendingUpdate();
      const message = formatDisplay({ instantTps: 0, avgTps, totalTokens, elapsedMs, cache });
      if (toast(message, "success", FINAL_STATS_DURATION_MS)) {
        lastToastAt = Date.now();
        lastToastMessage = message;
      }
    },

    clear(): void {
      // Show an update still waiting, then drop anything the throttle deferred again.
      flushPendingUpdate();
      cancelPendingUpdate();
    },
  };
}
