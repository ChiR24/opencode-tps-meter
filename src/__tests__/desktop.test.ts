/**
 * The OpenCode Desktop half, run the way the app runs it: the bundle on its own in a bare script
 * context, with nothing but timers and the host's two modules. A stray Node global throws here.
 */

import { beforeAll, describe, expect, it } from "bun:test";
import * as vm from "node:vm";
import { desktopBundle, desktopManifest } from "../../build.js";
import pkg from "../../package.json";

type Drawn = { content: string; color: string; tip?: string } | null;

let bundle = "";
beforeAll(async () => {
  const built = await Bun.build(desktopBundle);
  bundle = await built.outputs[0]!.text();
});

/** Loads the plugin as Desktop would. Pass the same `store` again to restart the app. */
function start(options: object, store = new Map<string, unknown>()) {
  let onEvent: (event: object) => void = () => {};
  let render: (view: object, props: object) => Drawn = () => null;
  let version = 0;
  // The app caches the composer with the toolbar in it. It rebuilds that for another chat or theme,
  // or on a redraw request such as a field's Blur() sends. A plugin's signal alone does not count.
  let requests = 0;
  let composer: { stamp: string; drawn: Drawn } = { stamp: "", drawn: null };
  const memo = new Map<string, { version: string; built: Drawn }>();
  const view = (dark: boolean) => ({
    dark,
    Memo: (key: string, version: string, build: () => Drawn) => {
      const cached = memo.get(key);
      const entry = cached?.version === version ? cached : { version, built: build() };
      memo.set(key, entry);
      return entry.built;
    },
  });
  const module: { exports: unknown } = { exports: undefined };
  const modules: Record<string, object> = {
    "@opencode/plugin": { defineWindow: (setup: unknown) => setup },
    "@opencode/ui": {
      text: (content: string, props: { color: string }) => ({ content, color: props.color }),
      tooltip: (_props: object, [trigger, tip]: [object, { content: string }]) => ({
        ...trigger,
        tip: tip.content,
      }),
    },
  };
  vm.runInNewContext(bundle, {
    module,
    exports: {},
    require: (id: string) => modules[id],
    setTimeout,
    clearTimeout,
  });

  const services: Record<string, object> = {
    Server: {
      OnEvent: (prefix: string) => ({
        Connect: (callback: typeof onEvent) => {
          expect(prefix).toBe("session.");
          onEvent = callback;
        },
      }),
    },
    Store: {
      SessionValue: (_name: string, initial: unknown) => ({
        Get: (id: string) => store.get(id) ?? initial,
        // The app stores plain data only; cloning rejects anything else.
        Set: (id: string, value: unknown) => store.set(id, structuredClone(value)),
      }),
    },
  };
  let dispose = () => {};
  (module.exports as (ctx: object) => void)({
    options,
    CreateSignal: () => ({ Fire: () => (version += 1), Version: () => version }),
    CreateEditor: () => ({ Blur: () => (requests += 1) }),
    GetService: (name: string) => services[name],
    AddSlot: (slot: { at: string; render: typeof render }) => {
      expect(slot.at).toBe("composer.toolbar");
      render = slot.render;
    },
    Disposing: { Connect: (callback: () => void) => (dispose = callback) },
  });

  return {
    store,
    quit: () => dispose(),
    redraws: () => requests,
    emit: (type: string, data: object) => onEvent({ type, data }),
    /** What the app shows with this chat open. */
    draw: (sessionId?: string, dark = true): Drawn => {
      const stamp = `${requests}:${sessionId}:${dark}`;
      if (stamp !== composer.stamp) {
        composer = { stamp, drawn: render(view(dark), { sessionId, compact: true }) };
      }
      return composer.drawn;
    },
  };
}

const text = (sessionID: string) => ({
  sessionID,
  assistantMessageID: "msg",
  ordinal: 0,
  delta: "abcd".repeat(10),
});

const stepEnded = (sessionID: string, input: number, read: number) => ({
  sessionID,
  finish: "stop",
  tokens: { input, output: 20, reasoning: 0, cache: { read, write: 0 } },
});

/** Streams two chunks a real interval apart: the desktop's events carry no timestamps. */
async function stream(app: ReturnType<typeof start>, sessionID: string): Promise<void> {
  app.emit("session.text.delta", text(sessionID));
  await new Promise((resolve) => setTimeout(resolve, 100));
  app.emit("session.text.delta", text(sessionID));
}

// Any live rate lands in the purple tier, and cannot decay before it is drawn.
const PURPLE = {
  enableColorCoding: true,
  slowTpsThreshold: 0,
  fastTpsThreshold: 1,
  extremeTpsThreshold: 2,
  rollingWindowMs: 30000,
};

describe("OpenCode Desktop plugin", () => {
  it("draws the live speed in its tier's colour and dims it once settled", async () => {
    const app = start(PURPLE);
    expect(app.draw("ses")).toBeNull();

    await stream(app, "ses");
    expect(app.draw("ses")?.content).toMatch(/^[\d.]+ TPS · avg [\d.]+ · 20 tok$/);
    expect(app.draw("ses")?.color).toBe("#a78bfa");
    expect(app.draw("ses", false)?.color).toBe("#7c3aed");

    app.emit("session.step.ended", stepEnded("ses", 100, 900));
    expect(app.draw("ses")?.content).toMatch(/^[\d.]+ TPS · 20 tok$/);
    expect(app.draw("ses")?.color).toBe("text-weak");
    expect(app.draw("ses")?.tip).toMatch(/ · 20 tok · 00:00 · cache 90% · session cache 90%$/);

    // Other chats and the new-session screen show nothing of this one.
    expect(app.draw("other")).toBeNull();
    expect(app.draw(undefined)).toBeNull();
    app.quit();
  });

  it("rebuilds the composer only for the chat on screen", async () => {
    const app = start(PURPLE);
    app.draw("ses");
    await stream(app, "background");
    expect(app.redraws()).toBe(0);

    await stream(app, "ses");
    expect(app.redraws()).toBeGreaterThan(0);
    // What the background chat did meanwhile is there on switching to it.
    expect(app.draw("background")?.content).toContain("20 tok");
    app.draw("ses");
    await stream(app, "background");
    expect(app.draw("background")?.content).toContain("40 tok");
    app.quit();
  });

  it("keeps a chat's last reading and session totals when the app restarts", async () => {
    const app = start(PURPLE);
    await stream(app, "ses");
    app.emit("session.step.ended", stepEnded("ses", 100, 900));
    app.emit("session.idle", { sessionID: "ses" });
    const before = app.draw("ses");
    expect(before?.content).toContain("TPS");
    app.quit();

    const restarted = start(PURPLE, app.store);
    expect(restarted.draw("ses")).toEqual(before);

    // 900 cached of 2,000 over both runs, not 0 of the 1,000 since the restart.
    await stream(restarted, "ses");
    restarted.emit("session.step.ended", stepEnded("ses", 1000, 0));
    expect(restarted.draw("ses")?.tip).toContain("cache 0% · session cache 45%");
    restarted.quit();
  });

  it("is plain without colour coding, and absent when disabled", async () => {
    const app = start({});
    await stream(app, "ses");
    expect(app.draw("ses")?.color).toBe("text-base");
    app.quit();

    expect(start({ enabled: false }).draw("ses")).toBeNull();
  });

  it("is published under the package's own version", () => {
    expect(pkg.exports["./gui-experimental"]).toBe("./dist/plugin.toml");
    const manifest = Bun.TOML.parse(desktopManifest(pkg)) as Record<string, string>;
    expect(manifest.id).toBe("opencode-tps-meter");
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.entry).toBe("desktop/init.js");
  });
});
