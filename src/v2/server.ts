/**
 * OpenCode v2 server plugin entry: it registers the package and does nothing else.
 *
 * The server has no UI surface, and the terminal and desktop halves run in processes of their
 * own that receive the server's events directly. A meter here would count every session's text
 * for readings nothing can show or reach.
 *
 * NOTE: do NOT add a `tui: true` field to the definition. The v1-style loader validates plugin
 * modules with v1-era shape rules (`readV1Plugin` in packages/opencode/src/plugin/shared.ts): a
 * `tui` key, when present, must be a FUNCTION, and anything else throws
 * `Plugin <spec> has invalid tui export` — which silently kills the whole plugin load. The host
 * finds the TUI half through `package.json` `exports["./tui"]`, never through a flag here.
 *
 * @module v2/server
 */

import type { V2PluginDefinition } from "./types.js";

export const v2ServerPlugin: V2PluginDefinition<unknown> = {
  id: "opencode-tps-meter",
  setup: () => {},
};

export default v2ServerPlugin;
