import { createTracker } from "../src/tracker.js";

/**
 * Time until the live reading is within 10% of a steady true rate, with output delivered the
 * way v2 hosts flush it: one chunk per 100ms. Also reports the worst reading seen on the way,
 * which is where the old tracker spiked (the opening chunk divided by a few milliseconds).
 */
function settle(targetTps: number, flushMs = 100): { ms: number; worst: number } {
  const t = createTracker();
  const base = 1_000_000;
  const perFlush = (targetTps * flushMs) / 1000;
  let worst = 0;
  for (let i = 0; i <= 100; i++) {
    t.recordTokens(perFlush, base + i * flushMs);
    const live = t.getSmoothedTPS();
    worst = Math.max(worst, live);
    if (t.isRateReady() && Math.abs(live - targetTps) <= targetTps * 0.1) {
      return { ms: i * flushMs, worst };
    }
  }
  return { ms: -1, worst };
}

/** Time until the live reading is within 10% of a new speed after the stream changes to it. */
function follow(fromTps: number, toTps: number, flushMs = 100): number {
  const t = createTracker();
  let at = 0;
  for (let i = 0; i < 50; i++) t.recordTokens((fromTps * flushMs) / 1000, (at += flushMs));
  for (let ms = flushMs; ms <= 5000; ms += flushMs) {
    t.recordTokens((toTps * flushMs) / 1000, (at += flushMs));
    if (Math.abs(t.getSmoothedTPS() - toTps) <= toTps * 0.1) return ms;
  }
  return -1;
}

console.log("live reading vs a steady stream flushed every 100ms:");
for (const target of [10, 90, 400, 900]) {
  const { ms, worst } = settle(target);
  console.log(
    `  ${String(target).padStart(4)} TPS -> within 10% after ${String(ms).padStart(4)}ms, peak ${worst.toFixed(1)}`
  );
}

console.log("live reading after the stream changes speed:");
for (const [from, to] of [[90, 30], [30, 90]] as const) {
  console.log(`  ${from} -> ${to} TPS: within 10% after ${follow(from, to)}ms`);
}
