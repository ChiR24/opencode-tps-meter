<div align="center">

# OpenCode TPS Meter

**Real-time AI token throughput visualization for OpenCode**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-Runtime-000?logo=bun&logoColor=white)](https://bun.sh)
[![OpenCode](https://img.shields.io/badge/OpenCode-Plugin-7C3AED?logo=code&logoColor=white)](https://opencode.ai)
[![NPM Version](https://img.shields.io/npm/v/opencode-tps-meter.svg)](https://www.npmjs.com/package/opencode-tps-meter)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](#license)

</div>

```
╔═══════════════════════════════════════════════════╗
║  92.4 TPS · avg 78.1 · 1,842 tok                  ║
╚═══════════════════════════════════════════════════╝
```

A live tokens-per-second meter for [OpenCode](https://opencode.ai), in the terminal and in OpenCode Desktop.

- **Live speed** that updates as fast as OpenCode sends text, with the average and token count beside it
- **Subagents**: each one's speed and the total while they run
- **Prompt cache hit rate** for the last step and for the session
- **Colors by speed**, if you turn them on
- **Dashboard** with the speed of every model you have used
- **Exact totals**: the provider's own token counts replace the estimate when a step ends

---

## Install

```bash
opencode plugin add opencode-tps-meter@latest
```

This adds the plugin to your global `~/.config/opencode/opencode.json`, for the terminal and OpenCode Desktop alike. You can also add it there by hand:

```json
{
  "plugins": ["opencode-tps-meter@latest"]
}
```

Restart OpenCode if the meter does not appear with the next reply.

**OpenCode Desktop (experimental).** The app asks you to enable the plugin the first time. The meter then sits in the message box; hover over it for the cache hit rates. Subagent totals and the dashboard are only in the terminal for now. Desktop's plugin API is still changing, so an app update can break this part.

---

## Reading the Meter

While the model writes, you see its speed right now, the average and the tokens so far:

```
92.4 TPS · avg 78.1 · 1,842 tok
```

When it is done, the average takes the first place and the cache hit rates appear, for this step and for the whole session:

```
78.1 TPS · avg 78.1 · 1,842 tok · cache 91% · session cache 64%
```

While the model writes a tool call or waits for a tool, no text arrives. The reading then holds its average and dims, so a long command does not look like a slow model.

While subagents run, the footer shows the total and each one's speed. The sidebar has the full list:

```
TPS Σ 318 | main 63 | explore(9B5c) 91 | explore(A1dF) 86 | general 78 | +2
```

### Commands

```text
/tps              open the dashboard (escape or q closes it)
/tps detail       show this session's stats in a toast
/tps detailed     add tool time, time to first token and overhead to the footer
/tps compact      back to the normal footer
/tps hidden       hide the meter
/tps reset        clear the dashboard's history
```

---

## Settings

Put settings in the plugin's entry in `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "opencode-tps-meter@latest",
      "options": { "enableColorCoding": true, "showTtft": true }
    }
  ]
}
```

This is the only place OpenCode Desktop reads. The terminal also reads these, where each one overrides those before it, and the plugin's entry overrides them all:

1. `.opencode/tps-meter.json` in your project
2. `~/.config/opencode/tps-meter.json`
3. Environment variables

| Option | Default | Environment variable | What it does |
|--------|---------|----------------------|--------------|
| `enabled` | `true` | `TPS_METER_ENABLED` | Turns the meter on or off |
| `showInstant` | `true` | `TPS_METER_SHOW_INSTANT` | Shows the live speed (Desktop always does) |
| `showAverage` | `true` | `TPS_METER_SHOW_AVERAGE` | Shows the average |
| `showTotalTokens` | `true` | `TPS_METER_SHOW_TOTAL_TOKENS` | Shows the token count |
| `showCacheHit` | `true` | `TPS_METER_SHOW_CACHE_HIT` | Shows the cache hit rates |
| `showElapsed` | `false` | `TPS_METER_SHOW_ELAPSED` | Shows how long the model has been writing |
| `showTtft` | `false` | `TPS_METER_SHOW_TTFT` | Shows the time to first token (terminal only) |
| `enableColorCoding` | `false` | `TPS_METER_ENABLE_COLOR_CODING` | Colors the live speed, see [Colors](#colors) |
| `slowTpsThreshold` | `10` | `TPS_METER_SLOW_TPS_THRESHOLD` | Red below this speed |
| `fastTpsThreshold` | `50` | `TPS_METER_FAST_TPS_THRESHOLD` | Green above this speed |
| `extremeTpsThreshold` | off | `TPS_METER_EXTREME_TPS_THRESHOLD` | Purple above this speed |
| `rollingWindowMs` | `500` | `TPS_METER_ROLLING_WINDOW_MS` | How much recent output the live speed averages. Longer is steadier, shorter follows changes sooner |
| `minVisibleTPS` | `0` | `TPS_METER_MIN_VISIBLE_TPS` | Hides live speeds below this |
| `updateIntervalMs` | `8` | `TPS_METER_UPDATE_INTERVAL_MS` | Shortest time between two updates |
| `initialDisplayDelayMs` | `10` | `TPS_METER_INITIAL_DISPLAY_DELAY_MS` | Extra wait before the first live speed |
| `fallbackTokenHeuristic` | `"chars_div_4"` | `TPS_METER_FALLBACK_HEURISTIC` | How tokens are estimated while streaming: `chars_div_4`, `chars_div_3` (better for code) or `words_div_0_75` (better for prose) |

---

## Colors

Set `enableColorCoding` to color the live speed:

| Color | Speed |
|-------|-------|
| 🔴 **Red** | Below `slowTpsThreshold` |
| 🟡 **Yellow** | Between the two |
| 🟢 **Green** | Above `fastTpsThreshold` |
| 🟣 **Purple** | Above `extremeTpsThreshold`, if you set it |
| ⚪ **Dimmed** | Nothing is being written: the reply is done, a tool is running, or the stream has paused |

For example, red below 50, yellow up to 100, green up to 250 and purple beyond that:

```json
{
  "enableColorCoding": true,
  "slowTpsThreshold": 50,
  "fastTpsThreshold": 100,
  "extremeTpsThreshold": 250
}
```

Each threshold must be higher than the one before it. If `slowTpsThreshold` is not below `fastTpsThreshold`, both go back to their defaults, so set the two together. An `extremeTpsThreshold` that is not above `fastTpsThreshold` is ignored.

---

## How It Measures

- **Only what the model writes counts**: text, reasoning and tool calls. Your prompts, tool results and files do not.
- **Speed is tokens over the time it took to write them.** The first piece of a reply counts toward the total but not toward the speed, because its writing time is unknown. That is why the first speed appears about 100ms into a reply.
- **The live speed averages the last half second**, and moves up to ten times a second, which is how often OpenCode sends text.
- **Tokens are estimated while streaming**, and the estimate is corrected per model against what the provider reports. The total of a finished step is the provider's own count.
- **Cache hit rate** is `cache.read / (input + cache.read + cache.write)`. It only reads 100% when the whole prompt came from the cache.
- **Time to first token** runs from the start of the turn to the model's first output.
- **Overhead** is what the session was billed for outside its replies, such as titles and compaction.

---

## Troubleshooting

- **`opencode plugin add` is not recognized:** update OpenCode.
- **No meter in the terminal:** open the command palette (`ctrl+p`), run **Open plugin manager dialog** and check that the meter is enabled. If it failed to load, `~/.local/share/opencode/log/opencode.log` says why, under `failed to load plugin`.
- **No meter in OpenCode Desktop:** list the plugin in the global `~/.config/opencode/opencode.json`. Desktop does not read a project's own config. Then enable it when the app asks.
- **The number or its color jumps around:** set `rollingWindowMs` to `1000`.
- **Token counts look off while streaming:** try another `fallbackTokenHeuristic`. Finished steps show the provider's count.

---

## Development

```bash
bun install
bun test
bun run build
```

To try your build, point the plugin's entry at the `dist` folder:

```json
{
  "plugins": ["file:///path/to/opencode-tps-meter/dist"]
}
```

[AGENTS.md](AGENTS.md) explains how the code is laid out and the rules that keep the readings right.

---

## License

MIT

---

<div align="center">

Made for the OpenCode community

</div>
