/**
 * OpenCode TPS Meter Plugin: the package root.
 *
 * One module serves both hosts: `server` is the v1 server plugin (the legacy toasts), and
 * `setup` is what v2 calls (see src/v2/dispatch.ts).
 *
 * @module opencode-tps-meter
 */

import { agentNameFromMessage } from "./agentName.js";
import { defaultConfig, loadConfigSync } from "./config.js";
import {
  CLEANUP_INTERVAL_MS,
  COUNTABLE_PART_TYPES,
  INVALID_FINISH_REASONS,
  MAX_MESSAGE_AGE_MS,
} from "./constants.js";
import {
  createIncrementalCounter,
  createTokenizer,
  tokenizerFor,
  type IncrementalCounter,
} from "./tokenCounter.js";
import { correctedAverage, createTracker } from "./tracker.js";
import type {
  AgentDisplayState,
  Config,
  Logger,
  MessageEvent,
  PluginContext,
  PluginHandlers,
  TPSTracker,
} from "./types.js";
import { createUIManager } from "./ui.js";
import { setupAuto as setupV2 } from "./v2/dispatch.js";
import type { V2Cleanup } from "./v2/types.js";

/**
 * Never `console.*`: the SDK spawns the TUI with inherited stdio, so console output lands on top
 * of it and corrupts the screen.
 */
const SILENT_LOGGER: Logger = { debug() {}, info() {}, warn() {}, error() {} };

interface MessageState {
  tracker: TPSTracker;
  firstTokenAt: number;
  lastTokenAt: number;
  /** A reasoning part produced tokens; otherwise reported reasoning was never streamed. */
  sawReasoning: boolean;
}

interface SessionState {
  /** Everything the session streamed; the main toast line describes the primary's. */
  aggregate: TPSTracker;
  firstTokenAt: number | null;
  messages: Map<string, MessageState>;
}

/**
 * v1 server plugin: shows the meter as toasts, for hosts without the TUI slot.
 *
 * Only with `toastFallback` on. Otherwise the footer in the TUI plugin does the work, and
 * counting every session's text here would be for nothing.
 */
function TpsMeterPlugin(context: PluginContext): PluginHandlers | Record<string, never> {
  const safeContext: Partial<PluginContext> = context || {};
  const logger = safeContext.logger || SILENT_LOGGER;

  let config: Config;
  try {
    config = loadConfigSync();
  } catch (error) {
    logger.warn("[TpsMeter] Failed to load config, using defaults:", String(error));
    config = defaultConfig;
  }

  if (!config.enabled) {
    logger.debug("[TpsMeter] Plugin disabled by configuration");
    return {};
  }
  if (!config.toastFallback) {
    return { event: async () => {} };
  }

  const ui = createUIManager(safeContext.client || {}, config);
  const algorithm = tokenizerFor(config);
  const tokenizer = createTokenizer(algorithm);

  const sessions = new Map<string, SessionState>();
  /**
   * Per-part stream state, by session. Part-type keys hold accumulated TEXT, because
   * `message.part.updated` diffs a full part against what deltas already counted. The `:live`
   * key holds an incremental counter instead: re-counting the whole text per delta was O(n^2).
   */
  const partTextCache = new Map<string, Map<string, string | IncrementalCounter>>();
  const messageRoles = new Map<string, Map<string, string>>();
  /** Agent names ride on message payloads only; parts never carry them. */
  const messageAgents = new Map<string, string>();
  const sessionAgents = new Map<string, string>();
  /** The first session to stream: the main chat. Subagents run in sessions of their own. */
  let primarySessionId: string | null = null;
  /** Per session: shows the first reading even if the stream pauses before the next part. */
  const displayTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** How recent a message's last token must be for it to be on screen. */
  const activityWindow = Math.max(config.rollingWindowMs, config.initialDisplayDelayMs * 4);
  let lastSweepAt = 0;

  logger.info("[TpsMeter] Plugin initialized and ready");

  function sessionOf(sessionId: string): SessionState {
    let session = sessions.get(sessionId);
    if (!session) {
      session = {
        aggregate: createTracker({ rollingWindowMs: config.rollingWindowMs }),
        firstTokenAt: null,
        messages: new Map(),
      };
      sessions.set(sessionId, session);
    }
    return session;
  }

  /** The part of a message id that tells it apart; every id shares the `msg_` prefix. */
  function abbreviateId(id: string): string {
    const stripped = id.startsWith("msg_") ? id.slice(4) : id;
    return stripped.length <= 6 ? stripped : `${stripped.slice(0, 6)}…`;
  }

  /** Subagents streaming right now: messages in any session but the primary. */
  function activeAgents(now: number): AgentDisplayState[] {
    const entries: AgentDisplayState[] = [];
    for (const [sessionId, session] of sessions) {
      if (sessionId === primarySessionId) {
        continue;
      }
      for (const [messageId, message] of session.messages) {
        if (now - message.lastTokenAt > activityWindow) {
          continue;
        }
        const name = messageAgents.get(messageId) || sessionAgents.get(sessionId) || "bg";
        entries.push({
          id: `${sessionId}:${messageId}`,
          label: `${name}(${abbreviateId(messageId)})`,
          instantTps: message.tracker.getSmoothedTPS(),
          avgTps: message.tracker.getAverageTPS(),
          totalTokens: message.tracker.getTotalTokens(),
          elapsedMs: now - message.firstTokenAt,
        });
      }
    }
    return entries.sort((a, b) => b.instantTps - a.instantTps);
  }

  /**
   * Shows the primary session's line with the subagents below it, or the subagents alone while
   * the primary is quiet or has no measurable rate yet.
   */
  function show(now: number): void {
    const agents = activeAgents(now);
    const primary = primarySessionId ? sessions.get(primarySessionId) : undefined;
    const aggregate = primary?.aggregate;
    const streaming = [...(primary?.messages.values() ?? [])].some(
      (message) => now - message.lastTokenAt <= activityWindow
    );
    if (streaming && aggregate?.isRateReady() && aggregate.getSmoothedTPS() >= config.minVisibleTPS) {
      ui.updateDisplay(
        aggregate.getSmoothedTPS(),
        aggregate.getAverageTPS(),
        aggregate.getTotalTokens(),
        aggregate.getElapsedMs(),
        agents
      );
    } else if (agents.length > 0) {
      ui.updateDisplay(0, 0, 0, 0, agents);
    }
  }

  function clearDisplayTimer(sessionId: string): void {
    clearTimeout(displayTimers.get(sessionId));
    displayTimers.delete(sessionId);
  }

  /** Drops a message's trackers and cached text. */
  function forgetMessage(sessionId: string, messageId: string): void {
    messageRoles.get(sessionId)?.delete(messageId);
    const parts = partTextCache.get(sessionId);
    for (const key of parts?.keys() ?? []) {
      if (key.startsWith(`${messageId}:`)) {
        parts?.delete(key);
      }
    }
    const session = sessions.get(sessionId);
    session?.messages.delete(messageId);
    if (session?.messages.size === 0) {
      session.aggregate.reset();
      session.firstTokenAt = null;
    }
  }

  /** Forgets messages that never completed: a crash, cancel or disconnect says nothing. */
  function sweepStaleMessages(now: number): void {
    if (now - lastSweepAt < CLEANUP_INTERVAL_MS) {
      return;
    }
    lastSweepAt = now;
    for (const [sessionId, session] of sessions) {
      for (const [messageId, message] of [...session.messages]) {
        if (now - message.lastTokenAt > MAX_MESSAGE_AGE_MS) {
          forgetMessage(sessionId, messageId);
        }
      }
    }
  }

  function partsOf(sessionId: string): Map<string, string | IncrementalCounter> {
    const parts = partTextCache.get(sessionId) ?? new Map<string, string | IncrementalCounter>();
    partTextCache.set(sessionId, parts);
    return parts;
  }

  /** Tokens a delta adds. Also remembers its text, so a full part update adds only the rest. */
  function countDelta(sessionId: string, messageId: string, partId: string, delta: string): number {
    const parts = partsOf(sessionId);
    for (const type of COUNTABLE_PART_TYPES) {
      const key = `${messageId}:${partId}:${type}`;
      parts.set(key, `${parts.get(key) ?? ""}${delta}`);
    }
    const liveKey = `${messageId}:${partId}:live`;
    let counter = parts.get(liveKey);
    if (counter === undefined || typeof counter === "string") {
      counter = createIncrementalCounter(algorithm);
      parts.set(liveKey, counter);
    }
    return counter.add(delta);
  }

  /** Tokens a full part adds to what was already counted for it. */
  function countPart(sessionId: string, key: string, text: string): number {
    const parts = partsOf(sessionId);
    const cached = parts.get(key);
    const previous = typeof cached === "string" ? cached : "";
    parts.set(key, text);
    return text.startsWith(previous)
      ? Math.max(0, tokenizer.count(text) - tokenizer.count(previous))
      : tokenizer.count(text);
  }

  /**
   * A chunk of output: `message.part.updated` carries the whole part so far (and on some hosts
   * the delta too), `message.part.delta` only the ids and the new text.
   */
  function handlePart({ part, delta, sessionID, messageID, partID }: MessageEvent["properties"]): void {
    if (part && !COUNTABLE_PART_TYPES.has(part.type)) {
      return;
    }
    const sessionId = part ? part.sessionID || sessionID || "default" : sessionID;
    const messageId = part ? part.messageID : messageID;
    if (!sessionId || !messageId || messageRoles.get(sessionId)?.get(messageId) !== "assistant") {
      return;
    }

    let tokens = 0;
    if (delta) {
      tokens = countDelta(sessionId, messageId, part?.id ?? partID ?? "delta", delta);
    } else if (part) {
      const text = part.text ?? part.reasoning ?? "";
      tokens = countPart(sessionId, `${messageId}:${part.id}:${part.type}`, text);
    }
    if (tokens === 0) {
      return;
    }

    const now = Date.now();
    sweepStaleMessages(now);
    const session = sessionOf(sessionId);
    primarySessionId ??= sessionId;
    let message = session.messages.get(messageId);
    if (!message) {
      message = {
        tracker: createTracker({ rollingWindowMs: config.rollingWindowMs }),
        firstTokenAt: now,
        lastTokenAt: now,
        sawReasoning: false,
      };
      session.messages.set(messageId, message);
    }
    message.lastTokenAt = now;
    message.sawReasoning ||= part?.type === "reasoning";
    message.tracker.recordTokens(tokens, now);
    session.aggregate.recordTokens(tokens, now);

    if (session.firstTokenAt === null) {
      session.firstTokenAt = now;
      const showLater = () => {
        displayTimers.delete(sessionId);
        show(Date.now());
      };
      displayTimers.set(sessionId, setTimeout(showLater, config.initialDisplayDelayMs));
    }
    if (now - session.firstTokenAt >= config.initialDisplayDelayMs) {
      clearDisplayTimer(sessionId);
      show(now);
    }

    logger.debug(
      `[TpsMeter] Session ${sessionId}: +${tokens} tokens, TPS: ${session.aggregate
        .getSmoothedTPS()
        .toFixed(1)} (avg: ${session.aggregate.getAverageTPS().toFixed(1)})`
    );
  }

  /** A message changed: its role and agent are first seen here, and its final figures last. */
  function handleMessage(info: NonNullable<MessageEvent["properties"]["info"]>): void {
    const sessionId = info.sessionID;
    const roles = messageRoles.get(sessionId) ?? new Map<string, string>();
    messageRoles.set(sessionId, roles.set(info.id, info.role));

    // Shared with the v1 TUI footer, so both label a session identically.
    const agentName = agentNameFromMessage(info);
    if (agentName) {
      messageAgents.set(info.id, agentName);
      sessionAgents.set(sessionId, agentName);
    }
    if (info.error) {
      logger.warn(`[TpsMeter] Message error for session: ${sessionId}`);
    }
    // Updates before completion must leave the text cache alone, or the next full part would
    // count everything already streamed a second time.
    if (info.role !== "assistant" || !info.time?.completed) {
      return;
    }

    const message = sessions.get(sessionId)?.messages.get(info.id);
    const output = info.tokens?.output ?? 0;
    const reasoning = info.tokens?.reasoning ?? 0;
    const streamed = message?.tracker.getTotalTokens() ?? 0;
    const streamedAvg = message?.tracker.getAverageTPS() ?? 0;
    const totalTokens = output + reasoning || streamed;
    // Rate what streamed over when it streamed (local clock on both ends), corrected by the
    // provider's count when the two agree. A message too short to time falls back to created ->
    // completed: both server timestamps, so the clocks never mix.
    let elapsedMs = message?.tracker.getElapsedMs() ?? 0;
    let avgTps = correctedAverage(
      streamedAvg,
      streamed,
      // Streamed reasoning with none reported is not comparable: unused.
      message?.sawReasoning ? (reasoning === 0 ? 0 : output + reasoning) : output
    );
    if (streamedAvg <= 0) {
      elapsedMs = Math.max(0, info.time.completed - (info.time.created ?? info.time.completed));
      avgTps = elapsedMs > 0 ? totalTokens / (elapsedMs / 1000) : 0;
    }

    if (info.finish && !INVALID_FINISH_REASONS.has(info.finish) && totalTokens > 0 && avgTps > 0) {
      ui.showFinalStats(totalTokens, avgTps, elapsedMs, {
        read: info.tokens?.cache?.read ?? 0,
        write: info.tokens?.cache?.write ?? 0,
        input: info.tokens?.input ?? 0,
      });
      logger.info(
        `[TpsMeter] Session ${sessionId} complete: ${totalTokens} tokens in ${(elapsedMs / 1000).toFixed(1)}s (avg ${avgTps.toFixed(1)} TPS)`
      );
    }
    messageAgents.delete(info.id);
    forgetMessage(sessionId, info.id);
  }

  function handleIdle(sessionId: string): void {
    logger.debug(`[TpsMeter] Session idle: ${sessionId}`);
    clearDisplayTimer(sessionId);
    sessions.delete(sessionId);
    partTextCache.delete(sessionId);
    messageRoles.delete(sessionId);
    sessionAgents.delete(sessionId);
    if (sessions.size > 0) {
      return;
    }
    // Nothing is running any more: the next session to stream is a new main chat.
    for (const pending of [...displayTimers.keys()]) {
      clearDisplayTimer(pending);
    }
    partTextCache.clear();
    messageRoles.clear();
    messageAgents.clear();
    sessionAgents.clear();
    primarySessionId = null;
    ui.clear();
  }

  return {
    event: async ({ event }) => {
      try {
        switch (event.type) {
          case "message.part.updated":
          case "message.part.delta":
            handlePart(event.properties);
            break;
          case "message.updated":
            if (event.properties.info) {
              handleMessage(event.properties.info);
            }
            break;
          case "session.idle":
            handleIdle(event.properties.sessionID || "default");
            break;
        }
      } catch (error) {
        logger.error("[TpsMeter] Error handling event:", String(error));
      }
    },
  };
}

/**
 * Dual-host entry.
 *
 * An OBJECT, not a bare function: v2 validates the default export against a schema that requires
 * an object and rejects a callable with `SchemaError(Expected object at ["default"])`. v1's own
 * `PluginModule` is `{ id?, server }`, so one object satisfies both: v1 reads `server`, v2 reads
 * `setup`, and each ignores the other's key.
 *
 * `setup` acts on the context it receives: v2's TUI process loads a package's ROOT export, so
 * this same module is the TUI plugin there and an empty server plugin in the service.
 */
const plugin: {
  id: string;
  server: typeof TpsMeterPlugin;
  setup: (ctx: unknown) => Promise<V2Cleanup | void>;
} = {
  id: "opencode-tps-meter",
  server: TpsMeterPlugin,
  setup: setupV2,
};

export default plugin;

// Types only: OpenCode would try to load an exported helper function as a plugin.
export type {
  AgentDisplayState,
  AgentIdentity,
  BufferEntry,
  Config,
  DisplayState,
  Logger,
  MessageEvent,
  OpenCodeClient,
  PluginContext,
  PluginHandlers,
  TokenCounter,
  TPSTracker,
  TPSTrackerOptions,
  UIManager,
} from "./types.js";
