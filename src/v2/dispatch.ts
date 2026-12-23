/**
 * Context-dispatching v2 setup.
 *
 * v2 gives server and TUI plugins the identical `{ id, setup }` signature, and the TUI
 * process loads a plugin package's ROOT export (verified against `opencode2` beta 17639,
 * and matching how other v2 TUI plugins lay out their package.json). So the root module
 * must serve whichever process loads it, and can only tell them apart by the context it
 * is handed: a TUI context has `ui.slot` and `data.on`. In the server there is nothing to do
 * (see v2/server.ts).
 *
 * The TUI module is loaded with a DYNAMIC import on purpose. Importing `@opentui/solid`
 * inside the service process throws
 * `Error: Environment variable "OPENTUI_FORCE_WCWIDTH" is already registered`, which kills
 * the plugin load. Keeping it behind a runtime import means the service never touches it.
 *
 * @module v2/dispatch
 */

import type { V2Cleanup, V2TuiContext } from "./types.js";

/** Built sibling of the root bundle. Non-literal so bundlers leave it as a runtime import. */
const TUI_MODULE_SPECIFIER = "./tui.mjs";

interface TuiModule {
  default?: { setup?: (ctx: V2TuiContext) => V2Cleanup | void };
}

function isTuiContext(ctx: unknown): ctx is V2TuiContext {
  const candidate = ctx as V2TuiContext | undefined;
  return (
    typeof candidate?.ui?.slot === "function" && typeof candidate?.data?.on === "function"
  );
}

/**
 * Runs the TUI half when loaded by the TUI, and nothing anywhere else. An unrecognised context
 * never throws, so an API change degrades to "no meter" instead of a failed plugin load.
 */
export async function setupAuto(ctx: unknown): Promise<V2Cleanup | void> {
  if (isTuiContext(ctx)) {
    const mod = (await import(TUI_MODULE_SPECIFIER)) as TuiModule;
    return mod.default?.setup?.(ctx);
  }
}
