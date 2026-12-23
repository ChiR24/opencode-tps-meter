/**
 * Tier-2 metrics for OpenCode v2: tokenizer calibration and turn decomposition.
 *
 * All of this is impossible on v1, for two structural reasons:
 *
 * - v1 events carry no timestamps at all, so tool execution could not be separated from
 *   model generation and time-to-first-token could not be measured.
 * - v1's StepStartPart carries neither the model nor the agent, so throughput could not be
 *   attributed. v2's session.step.started carries both.
 *
 * @module v2/metrics
 */

import type { V2ModelRef } from "./types.js";

/** Calibration is only trusted inside this band; outside it the sample is noise. */
const MIN_FACTOR = 0.25;
const MAX_FACTOR = 4;
/**
 * Heuristic tokens of evidence a factor remembers. Samples are weighted by size, so a
 * 25-token tool call (whose provider count includes call framing the arguments lack, ~2x in
 * live testing) barely moves a factor built on thousands of tokens; beyond this much
 * evidence, older samples fade so the factor still follows the model.
 */
const CALIBRATION_MEMORY_TOKENS = 20_000;
/** A step must stream at least this many heuristic tokens before it can calibrate. */
const MIN_CALIBRATION_TOKENS = 8;

export interface TurnMetrics {
  /** Milliseconds from turn start to the first streamed token. 0 when unknown. */
  ttftMs: number;
  /** Milliseconds spent inside tool execution during this turn. */
  toolMs: number;
  /** True when the turn was aborted; its numbers should not be trusted. */
  interrupted: boolean;
}

export interface ModelAttribution {
  /** `providerID/modelID[#variant]`, or "default" before any step.started is seen. */
  key: string;
  agent?: string;
}

export interface Calibration {
  factor: number;
  samples: number;
  /** Heuristic tokens behind the factor, capped at CALIBRATION_MEMORY_TOKENS. */
  weight?: number;
}

export interface MetricsOptions {
  /** Per-model calibration learned in earlier sessions. Out-of-band entries are ignored. */
  readonly initial?: Readonly<Record<string, Calibration>>;
  /** Called after every accepted sample, so the caller can persist the new factor. */
  readonly onCalibrated?: (modelKey: string, calibration: Calibration) => void;
}

interface SessionMetrics {
  turnStartedAt: number | null;
  firstTokenAt: number | null;
  toolMs: number;
  interrupted: boolean;
  /** Calls executing now. Tools can overlap, so time counts while any of them runs. */
  runningTools: Set<string>;
  /** Host timestamp when the first of `runningTools` began. */
  toolsSince: number;
  /** Heuristic tokens counted for the current step, for calibration. */
  stepHeuristicTokens: number;
  /** Fractional remainder so scaling never silently drops sub-token amounts. */
  carry: number;
  attribution: ModelAttribution;
}

export interface V2Metrics {
  onExecutionStarted(sessionID: string, at: number): void;
  onExecutionSettled(sessionID: string, interrupted: boolean): void;
  onStepStarted(sessionID: string, model: V2ModelRef | undefined, agent: string | undefined): void;
  onToolCalled(sessionID: string, callID: string, at: number): void;
  onToolSettled(sessionID: string, callID: string, at: number): void;
  onFirstToken(sessionID: string, at: number): void;
  /** Applies the learned factor to a raw heuristic count, carrying the remainder. */
  scale(sessionID: string, rawTokens: number): number;
  /** Folds one step's ground truth into the calibration for its model. */
  calibrate(sessionID: string, realTokens: number): void;
  turnOf(sessionID: string): TurnMetrics;
  attributionOf(sessionID: string): ModelAttribution;
  forget(sessionID: string): void;
  dispose(): void;
}

export function createMetrics(options: MetricsOptions = {}): V2Metrics {
  const sessions = new Map<string, SessionMetrics>();
  /** Learned per model, so it survives session churn and benefits every later session. */
  const calibration = new Map<string, Calibration>();
  for (const [key, saved] of Object.entries(options.initial ?? {})) {
    if (
      saved &&
      Number.isFinite(saved.factor) &&
      saved.factor >= MIN_FACTOR &&
      saved.factor <= MAX_FACTOR &&
      saved.samples > 0
    ) {
      calibration.set(key, {
        factor: saved.factor,
        samples: saved.samples,
        weight: typeof saved.weight === "number" && saved.weight > 0 ? saved.weight : undefined,
      });
    }
  }

  function get(sessionID: string): SessionMetrics {
    let state = sessions.get(sessionID);
    if (!state) {
      state = {
        turnStartedAt: null,
        firstTokenAt: null,
        toolMs: 0,
        interrupted: false,
        runningTools: new Set(),
        toolsSince: 0,
        stepHeuristicTokens: 0,
        carry: 0,
        attribution: { key: "default" },
      };
      sessions.set(sessionID, state);
    }
    return state;
  }

  function factorFor(key: string): number {
    return calibration.get(key)?.factor ?? 1;
  }

  return {
    onExecutionStarted(sessionID, at) {
      const state = get(sessionID);
      state.turnStartedAt = at;
      state.firstTokenAt = null;
      state.toolMs = 0;
      state.interrupted = false;
      state.runningTools.clear();
    },

    onExecutionSettled(sessionID, interrupted) {
      get(sessionID).interrupted = interrupted;
    },

    onStepStarted(sessionID, model, agent) {
      const state = get(sessionID);
      // A new step resets the calibration accumulator; each step is one closed sample.
      state.stepHeuristicTokens = 0;
      state.attribution = {
        key: model
          ? `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
          : state.attribution.key,
        agent: agent ?? state.attribution.agent,
      };
    },

    onToolCalled(sessionID, callID, at) {
      const state = get(sessionID);
      if (state.runningTools.size === 0) {
        state.toolsSince = at;
      }
      state.runningTools.add(callID);
    },

    onToolSettled(sessionID, callID, at) {
      const state = get(sessionID);
      if (state.runningTools.delete(callID) && state.runningTools.size === 0) {
        state.toolMs += Math.max(0, at - state.toolsSince);
      }
    },

    onFirstToken(sessionID, at) {
      const state = get(sessionID);
      if (state.firstTokenAt === null) {
        state.firstTokenAt = at;
      }
    },

    scale(sessionID, rawTokens) {
      if (rawTokens <= 0) {
        return 0;
      }
      const state = get(sessionID);
      state.stepHeuristicTokens += rawTokens;

      const factor = factorFor(state.attribution.key);
      if (factor === 1) {
        return rawTokens;
      }
      const scaled = rawTokens * factor + state.carry;
      const whole = Math.floor(scaled);
      state.carry = scaled - whole;
      return whole;
    },

    calibrate(sessionID, realTokens) {
      const state = get(sessionID);
      const heuristic = state.stepHeuristicTokens;
      state.stepHeuristicTokens = 0;
      state.carry = 0;

      if (realTokens <= 0 || heuristic < MIN_CALIBRATION_TOKENS) {
        return;
      }
      const sample = realTokens / heuristic;
      if (!Number.isFinite(sample) || sample < MIN_FACTOR || sample > MAX_FACTOR) {
        return;
      }

      const key = state.attribution.key;
      const existing = calibration.get(key);
      // A factor saved before weights existed counts as a modest amount of evidence.
      const weight = existing
        ? Math.min(existing.weight ?? existing.samples * 200, CALIBRATION_MEMORY_TOKENS)
        : 0;
      const next: Calibration = {
        factor: (existing ? existing.factor * weight : 0) + realTokens,
        samples: (existing?.samples ?? 0) + 1,
        weight: Math.min(weight + heuristic, CALIBRATION_MEMORY_TOKENS),
      };
      next.factor /= weight + heuristic;
      calibration.set(key, next);
      try {
        options.onCalibrated?.(key, { ...next });
      } catch {
        // Persisting is best-effort; the in-memory factor is already in effect.
      }
    },

    turnOf(sessionID) {
      const state = sessions.get(sessionID);
      if (!state) {
        return { ttftMs: 0, toolMs: 0, interrupted: false };
      }
      const ttftMs =
        state.turnStartedAt !== null && state.firstTokenAt !== null
          ? Math.max(0, state.firstTokenAt - state.turnStartedAt)
          : 0;
      return { ttftMs, toolMs: state.toolMs, interrupted: state.interrupted };
    },

    attributionOf(sessionID) {
      return sessions.get(sessionID)?.attribution ?? { key: "default" };
    },

    forget(sessionID) {
      sessions.delete(sessionID);
    },

    dispose() {
      sessions.clear();
      calibration.clear();
    },
  };
}
