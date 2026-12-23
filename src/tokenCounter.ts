/**
 * Heuristic token counting. No tokenizer, no dependencies: the estimates are corrected against
 * the provider's own counts elsewhere (v2/metrics.ts, correctedAverage).
 *
 * @module tokenCounter
 */

import { CHARS_DIV_3, CHARS_DIV_4, WORDS_DIV_0_75 } from "./constants.js";
import type { Config, TokenCounter } from "./types.js";

/** chars/4 (~75% accurate for English), words/0.75 (prose) or chars/3 (code). */
export type TokenizerAlgorithm = "heuristic" | "word" | "code";

/** The algorithm the `fallbackTokenHeuristic` setting names. */
export function tokenizerFor(config: Pick<Config, "fallbackTokenHeuristic">): TokenizerAlgorithm {
  switch (config.fallbackTokenHeuristic) {
    case "words_div_0_75":
      return "word";
    case "chars_div_3":
      return "code";
    default:
      return "heuristic";
  }
}

/** Counts the tokens of a whole text. */
export function createTokenizer(algorithm: TokenizerAlgorithm = "heuristic"): TokenCounter {
  if (algorithm === "word") {
    return { count: (text) => Math.ceil((text.match(/\S+/g)?.length ?? 0) / WORDS_DIV_0_75) };
  }
  const divisor = algorithm === "code" ? CHARS_DIV_3 : CHARS_DIV_4;
  return { count: (text) => Math.ceil(text.length / divisor) };
}

/**
 * A counter that consumes a stream of deltas without ever re-reading what came before.
 *
 * The naive approach — accumulate the text and diff `count(before)` against `count(after)`
 * — is O(total) per delta and therefore O(n^2) per response. With the word heuristic that
 * measured 10.2s to absorb a 186k-character response; this absorbs the same stream in
 * roughly the time it takes to scan each chunk once.
 *
 * Counts are identical to createTokenizer's for the text so far.
 */
export interface IncrementalCounter {
  /** Returns how many whole tokens this delta added. */
  add(delta: string): number;
}

const WHITESPACE = /\s/;

/** Creates an incremental counter matching the given batch algorithm. */
export function createIncrementalCounter(
  algorithm: TokenizerAlgorithm = "heuristic"
): IncrementalCounter {
  const divisor =
    algorithm === "word" ? WORDS_DIV_0_75 : algorithm === "code" ? CHARS_DIV_3 : CHARS_DIV_4;
  /** Words or characters so far. */
  let units = 0;
  let tokens = 0;
  /** The stream so far ends mid-word, so the next chunk may continue it. */
  let openWord = false;

  return {
    add(delta) {
      if (algorithm === "word") {
        for (const char of delta) {
          const isSpace = WHITESPACE.test(char);
          if (!isSpace && !openWord) {
            units += 1;
          }
          openWord = !isSpace;
        }
      } else {
        units += delta.length;
      }
      const added = Math.ceil(units / divisor) - tokens;
      tokens += added;
      return added;
    },
  };
}
