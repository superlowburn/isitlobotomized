<img src="assets/icon.svg" width="64" height="64" alt="">

# Is It Lobotomized?

A dead-simple, zero-jargon **"is this AI model lobotomized right now?"** checker for normal people — live at [`isitlobotomized.automadic.ai`](https://isitlobotomized.automadic.ai).

No benchmarks, no charts, no jargon. Just a clear **green / yellow / red** read on **Claude**, **ChatGPT & Codex**, **Gemini**, and **DeepSeek** based on live Reddit chatter from the last 24 hours.

## Quick start

```bash
# Run the web app (http://localhost:3456)
bun run start

# Auto-reload while developing
bun run dev

# Run the lightweight terminal CLI
bun run cli
bun run cli -- --receipts
bun run cli -- --json

# Run tests
bun test
```

## macOS Menu-Bar Widget (SwiftBar / xbar)

Symlink [`widgets/model-pulse.5m.sh`](widgets/model-pulse.5m.sh) into your SwiftBar or xbar plugins folder to get live `🟢Cl 🟡GPT 🟢Gem 🟢DS` dots in your menu bar every 5 minutes:

```bash
ln -s "$(pwd)/widgets/model-pulse.5m.sh" ~/Library/Application\ Support/SwiftBar/Plugins/model-pulse.5m.sh
```

Once `isitlobotomized.automadic.ai` is deployed, set `MODEL_PULSE_URL=https://isitlobotomized.automadic.ai/api/pulse` so the CLI and menu-bar widget read straight from the hosted API.

## API

- `GET /api/pulse` — Last stored snapshot (60-second edge cache). Each model has `coverageHours`, `dataAsOf` and `stale`.
- `GET /api/baselines` — 14-day average complaint rate per model
- `POST /api/snapshot` — Store a snapshot (needs the `x-automadic-key` header)
- `GET /api/health` — Health check

## How the data gets in

Arctic Shift returns HTTP 429 to Cloudflare's shared outbound IPs, so the Worker never fetches Reddit itself. `bin/push-snapshot.ts` runs on VGER every 15 minutes through launchd (`ops/com.automadic.isitlobotomized-push.plist`). It pages through the last 24 hours, scores each model and POSTs the result to `/api/snapshot`. A model whose fetch fails keeps its last good reading for up to 6 hours; after that it shows grey "Not enough data". Each run first checks Arctic Shift once. If it is unavailable or its latest r/ClaudeAI post is more than six hours old, the run skips collection and leaves the stored snapshot unchanged. Log: `/Users/vger/Library/Logs/isitlobotomized-push.log`.

## Deploy

Zero external dependencies — runs anywhere Bun runs, or via the included [`Dockerfile`](Dockerfile) (Fly.io, Railway, Render, Coolify, or any VPS behind Caddy/Cloudflare for `modelpulse.automadic.ai`).
