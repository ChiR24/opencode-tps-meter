/**
 * Configuration management for OpenCode TPS Meter Plugin
 *
 * Handles loading configuration from multiple sources in priority order:
 * 1. Project-level config (.opencode/tps-meter.json)
 * 2. Global config (~/.config/opencode/tps-meter.json)
 * 3. Environment variables (TPS_METER_*)
 *
 * @module config
 */

import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import type { Config } from "./types.js";
import {
  DEFAULT_UPDATE_INTERVAL_MS,
  DEFAULT_INITIAL_DISPLAY_DELAY_MS,
  DEFAULT_ROLLING_WINDOW_MS,
  DEFAULT_SLOW_TPS_THRESHOLD,
  DEFAULT_FAST_TPS_THRESHOLD,
} from "./constants.js";

const HEURISTICS: readonly string[] = ["chars_div_4", "chars_div_3", "words_div_0_75"];

/**
 * Default configuration values
 * Used when no config file is found or values are missing
 *
 * @constant {Config}
 */
export const defaultConfig: Config = {
  enabled: true,
  toastFallback: false,
  updateIntervalMs: DEFAULT_UPDATE_INTERVAL_MS,
  initialDisplayDelayMs: DEFAULT_INITIAL_DISPLAY_DELAY_MS,
  rollingWindowMs: DEFAULT_ROLLING_WINDOW_MS,
  showAverage: true,
  showInstant: true,
  showTotalTokens: true,
  showElapsed: false,
  showCacheHit: true,
  showTtft: false,
  minVisibleTPS: 0,
  fallbackTokenHeuristic: "chars_div_4",
  enableColorCoding: false,
  slowTpsThreshold: DEFAULT_SLOW_TPS_THRESHOLD,
  fastTpsThreshold: DEFAULT_FAST_TPS_THRESHOLD,
  extremeTpsThreshold: Infinity,
};

/**
 * Validates that a value is a boolean
 *
 * @param {unknown} value - Value to check
 * @returns {boolean} - Whether the value is a boolean
 */
function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/**
 * Validates that a value is a valid finite number
 * Rejects NaN, Infinity, -Infinity, and negative values for configuration
 *
 * @param {unknown} value - Value to check
 * @returns {boolean} - Whether the value is a valid finite number
 */
function isNumber(value: unknown): value is number {
  return typeof value === "number" && !isNaN(value) && isFinite(value) && value >= 0;
}

/**
 * Validates that a value is a string
 *
 * @param {unknown} value - Value to check
 * @returns {boolean} - Whether the value is a string
 */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/**
 * Clamps a number to a valid range
 *
 * @param {number} value - Value to clamp
 * @param {number} min - Minimum allowed value
 * @param {number} max - Maximum allowed value
 * @returns {number} - Clamped value
 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Merges partial config with defaults, validating each value
 *
 * @param {Partial<Config>} partial - Partial configuration to merge
 * @param {Config} defaults - Default configuration values
 * @returns {Config} - Merged configuration with defaults
 */
export function mergeConfig(partial: Partial<Config>, defaults: Config): Config {
  // Validate and clamp numeric values with bounds
  const updateIntervalMs = isNumber(partial.updateIntervalMs)
    ? clamp(partial.updateIntervalMs, 10, 5000)
    : defaults.updateIntervalMs;

  const initialDisplayDelayMs = isNumber(partial.initialDisplayDelayMs)
    ? clamp(partial.initialDisplayDelayMs, 0, 1000)
    : defaults.initialDisplayDelayMs;

  const rollingWindowMs = isNumber(partial.rollingWindowMs)
    ? clamp(partial.rollingWindowMs, 100, 30000)
    : defaults.rollingWindowMs;

  const minVisibleTPS = isNumber(partial.minVisibleTPS)
    ? clamp(partial.minVisibleTPS, 0, 10000)
    : defaults.minVisibleTPS;

  let slowTpsThreshold = isNumber(partial.slowTpsThreshold)
    ? clamp(partial.slowTpsThreshold, 0, 10000)
    : defaults.slowTpsThreshold;

  let fastTpsThreshold = isNumber(partial.fastTpsThreshold)
    ? clamp(partial.fastTpsThreshold, 0, 10000)
    : defaults.fastTpsThreshold;

  // Validate threshold ordering: slow must be less than fast
  if (slowTpsThreshold >= fastTpsThreshold) {
    slowTpsThreshold = defaults.slowTpsThreshold;
    fastTpsThreshold = defaults.fastTpsThreshold;
  }

  let extremeTpsThreshold = isNumber(partial.extremeTpsThreshold)
    ? clamp(partial.extremeTpsThreshold, 0, 10000)
    : defaults.extremeTpsThreshold;

  // At or below fast, the purple tier would swallow the green one
  if (extremeTpsThreshold <= fastTpsThreshold) {
    extremeTpsThreshold = defaults.extremeTpsThreshold;
  }

  return {
    enabled: isBoolean(partial.enabled) ? partial.enabled : defaults.enabled,
    toastFallback: isBoolean(partial.toastFallback)
      ? partial.toastFallback
      : defaults.toastFallback,
    updateIntervalMs,
    initialDisplayDelayMs,
    rollingWindowMs,
    showAverage: isBoolean(partial.showAverage)
      ? partial.showAverage
      : defaults.showAverage,
    showInstant: isBoolean(partial.showInstant)
      ? partial.showInstant
      : defaults.showInstant,
    showTotalTokens: isBoolean(partial.showTotalTokens)
      ? partial.showTotalTokens
      : defaults.showTotalTokens,
    showElapsed: isBoolean(partial.showElapsed)
      ? partial.showElapsed
      : defaults.showElapsed,
    showCacheHit: isBoolean(partial.showCacheHit)
      ? partial.showCacheHit
      : defaults.showCacheHit,
    showTtft: isBoolean(partial.showTtft)
      ? partial.showTtft
      : defaults.showTtft,
    minVisibleTPS,
    fallbackTokenHeuristic:
      isString(partial.fallbackTokenHeuristic) &&
      HEURISTICS.includes(partial.fallbackTokenHeuristic)
        ? partial.fallbackTokenHeuristic
        : defaults.fallbackTokenHeuristic,
    enableColorCoding: isBoolean(partial.enableColorCoding)
      ? partial.enableColorCoding
      : defaults.enableColorCoding,
    slowTpsThreshold,
    fastTpsThreshold,
    extremeTpsThreshold,
  };
}

/**
 * Loads and parses a JSON config file
 *
 * @param {string} filePath - Path to the config file
 * @returns {Partial<Config> | null} - Parsed config or null if file doesn't exist/invalid
 */
function loadConfigFile(filePath: string): Partial<Config> | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }

    const content = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(content) as unknown;

    if (typeof parsed !== "object" || parsed === null) {
      // Silently ignore invalid config files to prevent TUI log leak during resize
      // The SDK spawns TUI with stdio: "inherit" causing console output to bypass TUI
      return null;
    }

    return parsed as Partial<Config>;
  } catch (error) {
    // Silently ignore config load errors to prevent TUI log leak during resize
    // The SDK spawns TUI with stdio: "inherit" causing console output to bypass TUI
    return null;
  }
}

/** Which setting each environment variable sets, and how its text is read. */
const ENV_SETTINGS: ReadonlyArray<
  readonly [variable: string, setting: keyof Config, kind: "boolean" | "number" | readonly string[]]
> = [
  ["TPS_METER_ENABLED", "enabled", "boolean"],
  ["TPS_METER_TOAST_FALLBACK", "toastFallback", "boolean"],
  ["TPS_METER_UPDATE_INTERVAL_MS", "updateIntervalMs", "number"],
  ["TPS_METER_INITIAL_DISPLAY_DELAY_MS", "initialDisplayDelayMs", "number"],
  ["TPS_METER_ROLLING_WINDOW_MS", "rollingWindowMs", "number"],
  ["TPS_METER_SHOW_AVERAGE", "showAverage", "boolean"],
  ["TPS_METER_SHOW_INSTANT", "showInstant", "boolean"],
  ["TPS_METER_SHOW_TOTAL_TOKENS", "showTotalTokens", "boolean"],
  ["TPS_METER_SHOW_ELAPSED", "showElapsed", "boolean"],
  ["TPS_METER_SHOW_CACHE_HIT", "showCacheHit", "boolean"],
  ["TPS_METER_SHOW_TTFT", "showTtft", "boolean"],
  ["TPS_METER_MIN_VISIBLE_TPS", "minVisibleTPS", "number"],
  ["TPS_METER_FALLBACK_HEURISTIC", "fallbackTokenHeuristic", HEURISTICS],
  ["TPS_METER_ENABLE_COLOR_CODING", "enableColorCoding", "boolean"],
  ["TPS_METER_SLOW_TPS_THRESHOLD", "slowTpsThreshold", "number"],
  ["TPS_METER_FAST_TPS_THRESHOLD", "fastTpsThreshold", "number"],
  ["TPS_METER_EXTREME_TPS_THRESHOLD", "extremeTpsThreshold", "number"],
];

/**
 * Reads the `TPS_METER_*` environment variables, which take precedence over config files.
 * Unreadable values are skipped, so they do not hide a valid one from a file.
 */
function loadEnvConfig(): Partial<Config> {
  const envConfig: Record<string, unknown> = {};
  for (const [variable, setting, kind] of ENV_SETTINGS) {
    const text = process.env[variable];
    if (text === undefined) {
      continue;
    }
    if (kind === "boolean") {
      envConfig[setting] = text === "true";
    } else if (kind === "number") {
      const value = parseFloat(text);
      if (!isNaN(value)) {
        envConfig[setting] = value;
      }
    } else if (kind.includes(text)) {
      envConfig[setting] = text;
    }
  }
  return envConfig as Partial<Config>;
}

/**
 * Loads configuration from multiple sources in priority order:
 * 1. .opencode/tps-meter.json (project-level)
 * 2. ~/.config/opencode/tps-meter.json (global)
 * 3. Environment variables (TPS_METER_*)
 * 4. Inline overrides (v2 plugin `options`)
 *
 * Later sources override earlier ones.
 *
 * @returns {Config} - Resolved configuration with all defaults applied
 *
 * @example
 * const config = loadConfigSync();
 * if (config.enabled) {
 *   // Initialize plugin
 * }
 */
export function loadConfigSync(overrides?: Partial<Config>): Config {
  let mergedConfig: Partial<Config> = {};

  // Priority 1: Project-level config (.opencode/tps-meter.json)
  const projectConfigPath = path.join(
    process.cwd(),
    ".opencode",
    "tps-meter.json"
  );
  const projectConfig = loadConfigFile(projectConfigPath);
  if (projectConfig) {
    mergedConfig = { ...mergedConfig, ...projectConfig };
  }

  // Priority 2: Global config (~/.config/opencode/tps-meter.json)
  const homeDir = os.homedir();
  const globalConfigPath = path.join(
    homeDir,
    ".config",
    "opencode",
    "tps-meter.json"
  );
  const globalConfig = loadConfigFile(globalConfigPath);
  if (globalConfig) {
    mergedConfig = { ...mergedConfig, ...globalConfig };
  }

  // Priority 3: Environment variables (override config files)
  const envConfig = loadEnvConfig();
  mergedConfig = { ...mergedConfig, ...envConfig };

  // Priority 4: Inline overrides. On v2 these are the plugin's `options` from
  // opencode.json; v1 has no equivalent and passes nothing.
  if (overrides) {
    mergedConfig = { ...mergedConfig, ...overrides };
  }

  // Merge with defaults and return
  return mergeConfig(mergedConfig, defaultConfig);
}
