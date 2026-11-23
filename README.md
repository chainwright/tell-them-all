# Tell-them-all

For one-person shops that sell through Telegram. Say one phrase on Even Realities G2 glasses ("batch shipped") and every waiting customer gets their own exact message. Nothing goes out until you tap.

Entry for the Even Realities "Heads Up" hackathon (DoraHacks, 23–29 Nov 2026). Track 01 Messaging & News, plus Best Telegram integration.
Author: Elite Product LLC.

## How it works

```
Telegram (customers) ──> shop's Business bot ──> Tell-them-all server (Node + SQLite)
                                                   │  stores chats, finds orders, drafts replies,
                                                   │  sends through the Bot API
                                                   ▼
                     Even app WebView on the phone (this glasses app)
                                                   │  shows one card, sends Send / Edit / Later
                                                   ▼
                                             G2 glasses
```

- The server does all the Telegram work. The glasses app holds no Telegram token and never calls Telegram itself. With the phone locked the WebView can stall, so the server has to finish any send it has accepted.
- The glasses show one card at a time. The page carries our own action list (`Send to Anna` / `Edit` / `Later`). The OS contextual menu only holds secondary items (`Refresh`, `Privacy`).
- Double tap goes back one step. On the root list, double tap calls `shutDownPageContainer(1)` (the system exit dialog).
- Every action carries a client id, and the server applies each id at most once. If the WebView reloads in the middle of a send, the app retries with the same id and the customer still gets one message.
- State (screen, last cards, a pending action) is kept in `localStorage`, so a reload comes back on the same screen and never starts black.

### Reaching a customer (who gets what, and why)

| Channel | When | How |
|---|---|---|
| `chat` | The customer wrote to the seller in the last 24 h and the Business bot has the reply right | `sendMessage` with `business_connection_id`, sent from the seller's own account |
| `bot` | Otherwise, if the customer opened the shop bot through the link in the order confirmation | `sendMessage` from the shop bot |
| `phone` | Neither | Not sent. The card names the person and the reason ("quiet 24 h+, not on shop bot"), so nobody is dropped silently |

A customer who replies `STOP` gets no automated updates on any channel. A direct reply to their own question is still allowed.

### Orders from the chats

The seller's own Telegram chats are the order list. There is no order form and no sign-up.
- `server/orders.ts` uses fixed rules, no LLM. It looks for "I'll take …", "I'd like to order …", "беру / візьму …" and payments ("paid", "оплатил(а)", "оплатила", "переказала", including a payment-screenshot caption), and matches the item against the seller's catalogue (`fixtures/catalogue.demo.json`: names plus the words customers use).
- These are not orders: questions ("is the blue mug available?"), promises ("will pay tomorrow", "оплачу завтра", "haven't paid yet"), and "take" with no product ("I'll take a nap").
- Each match becomes one add-order card: `Anna: "paid"` / `Add to orders: blue mug · paid` / `Add order + tell Anna`. One tap puts the order on the list and sends the confirmation, which carries a "get updates" link to the shop bot, the privacy line and STOP. If Anna said "paid" after "I'll take…", her card is updated, not duplicated.
- `GET /api/orders` returns the open orders with each customer's channel and the split line for a fan-out: `Send 6: 1 bot · 4 chat · 1 phone`.

## Setup

Requirements: Node.js 22.18+ (it runs the TypeScript server directly) and macOS, Linux or Windows for the simulator.

```bash
npm ci --ignore-scripts     # no package needs an install script (see "Dependencies")
npm test                    # unit + HTTP tests, fake Telegram
npm run sim-check           # boots the simulator headless and checks the app end to end
npm run sim-orders          # day 2: fixture week -> add-order card -> one tap -> order + confirmation
npm run probes              # platform probes, results in docs/probes/PROBES.md
npm run demo                # everything local with the simulator window, fake Telegram, no credentials
```

Run it yourself:

```bash
npm run server              # without TELEGRAM_BOT_TOKEN: fake Telegram, in-memory DB, dev routes on
npm run dev                 # glasses app on http://127.0.0.1:5173
npm run simulate            # Even Hub simulator pointed at the dev server
```

With no Telegram credentials the server uses `FakeBotApi`, which keeps sent messages in memory. You can feed it Telegram updates by hand:

```bash
npm run feed -- fixtures/day1_echo.json   # posts the fixture updates to /dev/update
curl http://127.0.0.1:8787/dev/sent       # what the fake Bot API "sent"
```

### With a real Telegram bot (owner's step)

| Variable | Meaning |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Shop bot token from @BotFather. Its presence switches off the fake and the dev routes |
| `WEBHOOK_SECRET` | Required with a token; passed as `secret_token` in `setWebhook` and checked on every update |
| `APP_KEY` | Required with a token; the pairing key the seller types into the app's phone page |
| `BOT_USERNAME` | Shop bot username, for the "get updates" link |
| `ALLOWED_ORIGINS` | CORS origins of the glasses app, comma separated |
| `DB_PATH` | SQLite file (default `data/tell-them-all.sqlite`) |
| `CATALOGUE_PATH` | The seller's items and their aliases (default `data/catalogue.json`; without it, order detection is off) |

The seller connects the bot in Telegram > Settings > Telegram Business > Chatbots. Telegram dropped the Premium requirement for Business bots in Bot API 10.0. The server's HTTPS origin goes into `app/app.json` (network whitelist).

## What existed before 23 Nov 2026

No code. Before the build window we had only plans and research: the idea write-up, user notes, a reading of the Even Hub docs, and one throwaway check that Cyrillic renders in simulator 0.9.5. Everything in this repository was written from 23 Nov 2026 on. Open-source dependencies are listed below.

## Data and privacy

- The server stores what the order list needs: the customer's first name, username, Telegram chat id, message text and date, orders, and opt-outs. Data stays in one SQLite file on the shop's own server.
- The order confirmation tells the customer that the shop keeps messages to track orders, and that `STOP` stops updates.
- Nothing is sent without a tap on the glasses. The seller can disconnect the bot at any time in Telegram.
- The glasses app talks to one origin only, the shop's server (`app.json` whitelist, CORS on the server). It contains no API keys.
- Microphone: used only while the wearer holds the touchpad on the Edit screen.
- Secrets come from environment variables. They are never logged and never committed.

## Limits (honest)

- Built and tested in the simulator only. We have no G2 hardware, and the simulator does not reproduce BLE timing or the locked-phone lifecycle.
- Simulator 0.9.5 does not draw the system exit dialog. It receives `shutDownPageContainer` and clears the display (see `docs/probes/PROBES.md`).
- No real Telegram traffic yet: everything runs against `FakeBotApi` until a bot token and test accounts exist.
- Voice to text is not wired in yet. The Edit screen captures microphone audio but leaves the reply text unchanged.
- Order detection uses rules: it reads one item per message, no quantities, and only the catalogue's aliases. Every match is a proposal that the seller confirms.
- Emoji are removed from the glasses text because the firmware font has none. The messages that go out are unchanged.
- No real seller has used it yet.

## Dependencies

Pinned exact versions, installed with `--ignore-scripts`:
`@evenrealities/even_hub_sdk` 0.0.16, `@evenrealities/evenhub-simulator` 0.9.5 (dev), `vite` 6.4.6 (dev), `typescript` 5.9.3 (dev), `@types/node` (dev).
`esbuild` (pulled in by Vite) declares a `postinstall` script. It is not needed: the platform binary comes as an optional dependency and works without it.
The server has no runtime dependencies. It uses `node:http` and `node:sqlite`.

## License

MIT © 2026 Elite Product LLC
