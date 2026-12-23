# Mirrai

> *"When they're not beside you, they're still here."*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/Ch1rpys/Mirrai/actions/workflows/ci.yml/badge.svg)](https://github.com/Ch1rpys/Mirrai/actions/workflows/ci.yml)
[![GitHub Stars](https://img.shields.io/github/stars/Ch1rpys/Mirrai?style=social)](https://github.com/Ch1rpys/Mirrai/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6.svg)](https://typescriptlang.org)
[![React](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev)
[![Node.js](https://img.shields.io/badge/Node.js-24+-339933.svg)](https://nodejs.org)

<p>
  <a href="https://atomgit.com/Ch1rpys/Mirrai"><img alt="AtomGit" src="https://atomgit.com/Ch1rpys/Mirrai/star/new_badge.svg"></a>
</p>

[简体中文](README.md) | **English**

![Mirrai landing page](docs/images/landing-hero.png)

Mirrai is an open-source, self-hosted AI companion that rebuilds a person's digital persona from real chat history — their tone, their habits, even the moments they go cold. Your records and uploads stay on your machine, 12 LLM providers plug in out of the box, and it ships with something no other companion product has: a **graduation mechanism** — designed not to keep you, but to help you say goodbye.

[![Try Mirrai online](https://socialistic.ai/api/embed/mirrai-5f4a9f?lang=en)](https://socialistic.ai/en/skill/mirrai-5f4a9f?utm_source=github&utm_medium=readme&utm_campaign=20261213-recent-fortune-companion-apps&utm_content=badge)

Want to see how it works before setting up Docker, Node.js, and PostgreSQL locally? You can [try Mirrai persona distillation and companion chat online](https://socialistic.ai/en/skill/mirrai-5f4a9f?utm_source=github&utm_medium=readme&utm_campaign=20261213-recent-fortune-companion-apps&utm_content=hyperlink) right in your browser (exported persona packs, farewell letters, and memory exports persist via Artifacts; for private real-world logs, self-hosting locally below keeps everything on your own machine).

> ⚠️ The app UI is Chinese-first: Simplified Chinese, plus a machine-converted Traditional Chinese interface. Full localisation into other languages is on the [roadmap](#roadmap). English-speaking users can still set it up, the landing page is bilingual, and the emotion trigger words have English versions.

## Why Mirrai is different

| | |
|---|---|
| 🧬 **Multi-stage persona distillation** | A real pipeline (intake → persona analysis → structured build → merge) produces a 7-layer persona: personality, speaking style, catchphrases, attachment style, love language, conflict style, touching moments. Not a "paste logs into a prompt" wrapper. |
| 🎭 **Dynamic emotion state machine** | 6 emotional states (warm / playful / nostalgic / melancholic / happy / distant) drift with the conversation and change reply tone in real time. The state is inferred by the LLM reading the exchange, with a keyword heuristic as fallback. |
| 🎓 **Graduation mechanism** | Intimacy grows through conversation. When the system detects you're at peace, it offers "graduation": an AI-written farewell letter, then the persona sleeps. Success is measured by graduation rate, not retention. The mechanism is only ever a suggestion — you choose whether the app may raise it (suggest / manual only / off), globally or per persona. An offer is made once and then goes quiet for a while; a refusal is not a closed door. After graduation the persona stops receiving reminders, stops being recommended, and stops answering — but the letter is kept, and waking the persona does not destroy it. There is a third state too: **take a break**, for when you want neither a goodbye nor a conversation. |
| 🧠 **Memory that grows on its own** | After enough has been said, the persona extracts what was worth keeping on its own — no button, and pressing a button twice no longer stores everything twice. Every reply shows which memories it recalled, so a detail from three months ago is visibly *recalled* rather than invented. Memories about you and memories about them are kept apart. |
| ✉️ **Letters, and the distance** | Some things cannot be said into a chat box. Write one and keep it forever, or hand it over — it is answered about a day later, because a person does not reply in three seconds. There is also a list of things to say "when they come back", and a **"we can't reach each other right now"** state that is deliberately *not* a breakup: the reminders stop and the register turns to a letter's. |
| 💬 **They can speak first** | Off by default. The frequency is yours to set, and zero is a real value: an app that speaks first is something you buy, not something you are given. When it is on, it goes out over the channel you have already bound — WeChat, Feishu — and it respects your quiet hours. |
| 🔌 **12 LLM providers** | OpenAI, Claude, DeepSeek, Kimi, Qwen, Doubao, 302.ai, Atlas Cloud, Cheaper Inference, Dify, Xunfei — and Ollama for fully local inference. |
| 💬 **WeChat via official ClawBot** | Connect to WeChat through the official "ClawBot" plugin (Tencent iLink protocol) — scan a QR code, authorize, and chat with your persona in WeChat. Shares persona and memory with the web app. **No ban risk**: this is a first-party WeChat channel, not a third-party protocol. | |
| 🔒 **Local-first** | Uploads stay in `./uploads/`. With Ollama, nothing ever leaves your machine. |

## Comparison

| Capability | Mirrai | Character.AI / Linky | SillyTavern |
|---|---|---|---|
| Persona built from real chat logs | ✅ multi-stage distillation | ❌ manual | ⚠️ manual prompting |
| Emotion states drift with conversation | ✅ 6-state machine | ⚠️ limited | ⚠️ manual |
| Fully local data | ✅ | ❌ cloud | ✅ |
| Swappable LLM backends | ✅ 12 providers / local | ❌ locked | ✅ |
| Designed to help you let go | ✅ graduation | ❌ | ❌ |
| Open source, self-hosted | ✅ MIT | ❌ | ✅ |

## What stage six added

Stage six made two things shippable: **sound more like them**, and **be useful enough to keep using**.

- Every source of chat records goes into one record table; 17 import formats, previews, incremental re-imports and optional redaction.
- Tone, acts, moods, reply rhythm, terms of address and the people and things they care about are measured from the records and used in generation; replies can arrive late, split into bubbles, or close a conversation.
- Beyond text: stickers, voice notes, the voice archive, photos, video, phone mode, and optional voice cloning (sound only, off by default, explicit consent).
- Looking back: on this day, the yearly report, the relationship heart-rate chart, the map and songs, the printable manual, search and "did they say this".
- Bringing it back to the real person: the wait gauge, rehearsal room, wording helper, role swap, mirror and the counsellor summary.
- Farewell and daily use: time capsules, the taper, sealing, the memory book, memorial mode and family sharing; backup and restore, app lock, encryption at rest, push, channels, MCP / CLI / plugins / group chat.
- The optional local model: the tone reference is generated on your own machine, off by default. Setup and limits are in [docs/local-adapter.md](docs/local-adapter.md).

The full release notes are in [docs/releases/v1.4.0.md](docs/releases/v1.4.0.md) (Chinese); what is still unfinished or waiting on real conditions is in [docs/releases/undone-v1.4.0.md](docs/releases/undone-v1.4.0.md).

## Quick start

### Docker (recommended)

```bash
git clone https://github.com/Ch1rpys/Mirrai.git
cd Mirrai
cp .env.example .env   # set JWT_SECRET and at least one LLM API key
docker compose up -d
```

Then open http://localhost:3000 — PostgreSQL is included.

### From source

Requirements: Node.js 24+, pnpm, PostgreSQL 14+, Python 3.9+ (optional, for the distillation engine)

```bash
git clone https://github.com/Ch1rpys/Mirrai.git
cd Mirrai
pnpm install
pip3 install -r skill-engine/requirements.txt   # optional
cp .env.example .env                            # configure DATABASE_URL, JWT_SECRET, an LLM key
createdb mirrai
pnpm db:push                                    # a fresh install; use pnpm db:migrate to upgrade
pnpm dev
```

Redis is optional: without it the app still runs and the rate limiter counts in process.
To have the limits mean the same thing across instances, `pnpm setup:redis` installs one
and the app takes care of the rest.

### macOS one-click

Download `Mirrai-macOS-arm64.dmg` from [Releases](https://github.com/Ch1rpys/Mirrai/releases) — Node.js and PostgreSQL bundled, zero dependencies (Apple Silicon, macOS 13+).

### Windows one-click

Download `Mirrai-Setup-x64.exe` from [Releases](https://github.com/Ch1rpys/Mirrai/releases) and run the installer — Node.js and PostgreSQL are bundled, so there is no database to install, no administrator rights needed, and nothing is written to the registry (Windows x64).

After the install, start Mirrai from the Start menu (or the desktop). A window with a **progress bar** shows what is happening — "initialising the database", "synchronising the schema", "starting the server", "ready" — so the first launch, which does take a minute or two, never looks like it has hung. Data lives in `%APPDATA%\Mirrai`; uninstalling goes through "Apps & features".

> PostgreSQL refuses to run under an Administrator account on Windows. If you started it from an elevated prompt, run it as a normal user instead.

To build it yourself: `powershell -ExecutionPolicy Bypass -File scripts\build-windows-app.ps1` (Inno Setup is needed for the installer) — see [docs/windows-build-guide.md](docs/windows-build-guide.md).

### WeChat (optional)

Mirrai connects to WeChat through the official **「微信ClawBot」** plugin (Tencent iLink protocol) — no third-party protocol, so no account-ban risk.

1. Update WeChat to **8.0.70+** and open 我 → 设置 → 插件. You need the 「微信ClawBot」 entry to be visible (the feature is rolling out gradually — iOS first).

> ℹ️ The WeChat authorization QR code expires quickly (measured at roughly 90 seconds). Mirrai automatically issues a fresh one whenever it expires, so the code on screen stays valid for as long as the connection window is open — no need to restart.
2. In Mirrai, go to 设置 → 微信 → 连接微信, then scan the QR code with WeChat and confirm.
3. Pick a default persona in 设置 → 微信 → 默认分身.

The channel is 1:1 private chat (an official limit: it cannot be added by other users or to groups), so the counterpart is you. You can switch personas and graduate from inside WeChat:

| Command | Effect |
|---|---|
| `/使用 <persona name>` | Switch the active persona |
| `/分身列表` | List available personas |
| `/当前分身` | Show the active persona |
| `/毕业` | Generate the farewell letter and complete graduation |

Each command also has an English spelling — `/use`, `/personas`, `/current`, `/graduate`
and `/help` — and the reply comes back in the language of the command you typed.

Commands never consume a model call. A switch applies to the current session only; the default persona is restored after a restart.

## Commands

```bash
pnpm dev            # development server with HMR
pnpm build          # production build
pnpm start          # run the production build
pnpm check          # TypeScript type check
pnpm test           # run the test suite
pnpm db:push        # push the current schema (fresh installs)
pnpm db:migrate     # run the migration files in order (upgrades)
pnpm setup:redis    # install a Redis (optional; makes limits shared across instances)
pnpm audit:i18n     # scan for server-side Chinese text without an English counterpart
pnpm i18n:hant      # generate the Traditional Chinese dictionary from the Simplified one
pnpm gate           # the full gate: typecheck, tests, copy audit, structure gate, both builds, doc links
pnpm gate -- --fast # skip the two builds while working; a commit still needs the full run
pnpm mirrai -- import <file> --persona <id> --user <id>
                    # command line: import / distill / measure / export / eval / backup / doctor — see docs/cli.md
pnpm mcp            # MCP stdio server for Claude Desktop / Cursor and similar clients — see docs/mcp.md
pnpm docs:dev       # docs site in development (VitePress)
pnpm docs:build     # build the docs site
pnpm docs:preview   # preview the built docs site
```

## Environment variables (stage six)

The full list, with longer comments, is in `.env.example`. These are the variables added in stage six.

| Variable | What it does | Default |
|---|---|---|
| `MAX_IMPORT_BYTES` | Largest single imported file | 2 GiB |
| `MAX_IMPORT_UNPACKED_BYTES` | Largest unpacked archive | 8 GiB |
| `OLLAMA_EMBED_MODEL` | Local embedding model (exemplar retrieval, semantic crisis recognition) | `bge-m3` |
| `PROMPT_LAYOUT` | System-prompt order: `classic` (current) or `cache` (stable prefix first, for provider prompt caching) | `classic` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Web-push key pair; generated into `vapid.json` in the data directory on first use | generated |
| `VAPID_SUBJECT` | Contact address required by the push service | `mailto:mirrai@localhost` |
| `APNS_KEY_ID` / `APNS_TEAM_ID` / `APNS_TOPIC` / `APNS_PRIVATE_KEY` / `APNS_KEY_PATH` / `APNS_ENVIRONMENT` | APNs credentials for the iPhone shell; empty = native push off | empty / `production` |
| `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY` | Firebase service account for the Android shell; empty = native push off. The phone shell source is in `mobile/`; setup is in `docs/native-shells.md` | empty |
| `STT_ENGINE` | Voice transcription: `provider` / `whisper-cpp` / `http` / `off` | `provider` |
| `WHISPER_CPP_BIN` / `WHISPER_CPP_MODEL` | whisper.cpp binary and model (local paths) | empty |
| `STT_HTTP_URL` | Local transcription service (OpenAI-compatible) | empty |
| `STT_HTTP_ALLOW_REMOTE` | Allow that service to be off this machine | `false` |
| `TTS_ENGINE` | Read-aloud engine: `edge` / `piper` / `http` / `off`; `edge` sends the text to Microsoft (existing behaviour) | `edge` |
| `PIPER_BIN` / `PIPER_MODEL` | piper binary and voice model | empty |
| `TTS_HTTP_URL` | Local speech service | empty |
| `MAP_TILE_URL` | Map tiles; only when set does the map switch appear (the tile server can see what you are looking at) | empty |
| `WEATHER_ENABLED` | `false` removes weather from the whole instance (each persona's switch defaults to off anyway) | `true` |
| `OPENAI_COMPAT_ENABLED` | `false` disables the OpenAI-compatible endpoint (it is unusable without a key anyway) | `true` |
| `MIRRAI_PLUGINS` | `on` loads `<data dir>/plugins/*/index.mjs` | empty (off) |
| `MIRRAI_API_KEY` | The key the MCP process uses to identify itself | empty |

## Ethics & boundaries

- Only upload chat logs **you have the right to use**; model real people with their consent.
- Mirrai is **not a replacement for real relationships** — it's a space to finish unfinished conversations. That's why graduation exists.
- **AI transparency**: by default, a persona admits it's an AI when asked in earnest (set `PERSONA_AI_TRANSPARENCY=false` for full immersion mode).
- **Your uploads stay on this machine.** Model calls send only what the provider you configured needs; the cloud voice clone uploads reference audio only after you explicitly confirm. The full outbound list is [docs/egress.md](docs/egress.md).
- **Not a substitute for professional help**. If you're struggling, please talk to a professional.

### Rate limiting and multiple instances: Redis works out of the box

Request rate limiting (`server/_core/rate-limit.ts`) uses in-memory token buckets by default.
That is enough for a single self-hosted instance, but with **multiple instances each process
keeps its own counters** — so the effective limit grows with the number of instances. The
scheduler has the same problem: two copies of Mirrai would deliver the same anniversary
reminder twice.

Both are now Redis's problem, and **you do not have to configure anything, or download
anything either**. The app looks for Redis in this order:

1. `REDIS_URL`, if you set it
2. a Redis already listening on the default port
3. **the one that came with the app** (see the table below)
4. **one it starts itself** — it starts a server on a port of its own choosing, and writes
   the port down under `MIRRAI_DATA_ROOT`, so the other copies of Mirrai on this machine
   share it (run two instances and the budget is still one)

**Redis ships inside the installer.**

| How you install it | Where Redis comes from |
|---|---|
| The macOS `.dmg` | Bundled in `Mirrai.app` (`Contents/Resources/redis/`); the app starts it and stops it with itself |
| The Windows `.zip` / `.exe` | Bundled in the `redis\` folder next to the app; same arrangement |
| Docker | The image installs `redis-server`; `docker compose` additionally runs a `redis` container |
| From source | `pnpm setup:redis` — one command, and it works out whether it is brew, apt, apk, dnf or yum |

A machine without `redis-server` still starts: the limiter falls back to counting in
process, and the log says so. Redis makes the limits mean the same thing in every process;
it is not what makes the app run.

To turn the shared store off, put `MIRRAI_REDIS=off` in `.env`.

### Database migrations: which command to use

- **A fresh installation**: `pnpm db:push`. It pushes the current schema straight to the
  database, which is the fastest way in.
- **An existing installation you are upgrading**: `pnpm db:migrate`. It runs the migration
  files in `drizzle/` in order.

`db:migrate` only works on an installation that has already been `db:push`ed: the tool
skips the `0000`/`0001` whole-database dumps, because they assume the base tables are
already there. A fresh installation has no base tables, so the migrations would give you
an empty database — use `db:push` there.

## Documentation

- [docs/api.md](docs/api.md) — the OpenAI-compatible endpoint and how it differs from OpenAI
- [docs/cli.md](docs/cli.md) — the command line: every subcommand, `--json`, exit codes
- [docs/mcp.md](docs/mcp.md) — the MCP server: setup, five tools, what leaves the machine
- [docs/qq-bot.md](docs/qq-bot.md) — the official QQ bot channel
- [docs/plugins.md](docs/plugins.md) — local plugins: the switch, the two plugin shapes, and safety
- [docs/egress.md](docs/egress.md) — everything the app connects to
- [docs/backup.md](docs/backup.md) — complete backup and restore
- [docs/encryption.md](docs/encryption.md) — encryption at rest for database text
- [docs/native-shells.md](docs/native-shells.md) — the native phone shells and system push
- [docs/local-adapter.md](docs/local-adapter.md) — the optional local adapter
- [docs/macos-build-guide.md](docs/macos-build-guide.md) / [docs/windows-build-guide.md](docs/windows-build-guide.md) — building the installers yourself
- [docs/product-concept.md](docs/product-concept.md) — the product concept and its principles
- [docs/creation-story.md](docs/creation-story.md) — the story behind it (in Chinese)
- [docs/releases/v1.4.0.md](docs/releases/v1.4.0.md) — what v1.4.0 changes
- [docs/releases/undone-v1.4.0.md](docs/releases/undone-v1.4.0.md) — what v1.4.0 still leaves unfinished or waiting on real conditions

## Roadmap

- [x] Multi-stage persona distillation pipeline
- [x] 6-state emotion engine + intimacy system
- [x] Graduation mechanism (farewell letter + dormancy/awakening)
- [x] 12 LLM providers
- [x] WeChat ClawBot channel integration
- [x] Diary / memory nodes / analytics / TTS
- [x] SillyTavern character card (PNG v2) import/export
- [x] Guided questionnaires (a persona with no chat logs)
- [x] Traditional Chinese UI (machine conversion, `pnpm i18n:hant`) + English emotion trigger words (C8.14)
- [ ] Full UI in other languages (needs human translation)
- [x] Local plugin system + docs site (C9.7; plugins are off by default)
- [ ] Online plugin / template marketplace (needs a hosted service; not built)
- [x] Group chat mode (C9.8; effect not yet measured on real records)
- [x] Docs site (VitePress; `pnpm docs:dev` / `docs:build` / `docs:preview`)
- [x] One record table for every source + 17 built-in import formats (A1–A4, C1.1)
- [x] Chunked distillation, record evidence, persona version history (B1.1–B1.10)
- [x] Record reader / literal search / "did they say this" (C2.2, C2.3, C2.10)
- [x] Ruler extensions: discriminator, blind sessions, ablation, drift, auditions (B8.1–B8.5; effect not yet measured on real records)
- [x] Evaluation stats: confidence intervals, stratified metrics, history, material report (B8.6, B8.7, B8.9, B8.10)
- [x] Time capsules, global inbox, reunion countdown, taper, seal, memory book, memorial mode, family sharing, oral accounts (C5–C7)
- [x] Complete backup / app lock / encryption at rest / recycle bin / diagnostics / accessibility (C8.3–C8.5, C8.10–C8.12, C8.14)
- [x] Safety and ethics: harm filter, consent tool, late-night protection, inference view, provenance underlines, semantic crisis recognition (C10.1–C10.7; effect partly not yet measured on real records)
- [x] Channels and ecosystem: Telegram / Discord / Matrix / QQ, OpenAI-compatible endpoint, MCP, CLI, persona bundles, local plugins (C9.1–C9.7; effect partly not yet measured on real records)
- [x] Model layer: per-purpose roles, sampling, `extraBody` (B2.8); `logit_bias` / grammar were decided against in this stage (B9.3, implementations kept off by default)
- [x] Local adapter (B9.1; 1.7B/4B 4-bit QLoRA and the voice-reference mode were really run on this machine and blind-judged; Windows/Linux real machines still unverified); shallow fusion (B9.2) was decided against (implementation kept off by default)

## The story

Mirrai was written by an NLP student who was terrified of losing someone — so terrified he started writing her into code. The full creation story (in Chinese) is here: [docs/creation-story.md](docs/creation-story.md).

## Tech stack

React 19 + TypeScript + Vite + Tailwind 4 + Radix UI on the client; Express + tRPC 11 (end-to-end type safety) + PostgreSQL/Drizzle on the server; the official WeChat ClawBot channel (Tencent iLink protocol); a Python skill-engine for distillation; Vitest for tests. Full architecture details in the [Chinese README](README.md#技术架构).

## Contributing

Issues and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Ch1rpys
