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

### One sentence, every waiting customer ("batch shipped")

Hold the touchpad on the list and say the update. On release the glasses show who gets what:

```
You said: "batch shipped."
9 orders -> SHIPPED
Send 9: 6 bot · 2 chat · 1 phone
Not sent: Lena - quiet 24 h+, not on shop bot
"Hi Anna, your blue mug shipped today!"
> Send to 8   Preview all 9   Later
```

- **Facts** (`server/facts.ts`, fixed rules, no LLM): shipped, delay ("the kiln broke, orders ship Monday": the day, and the reason only if she said it), sold out, back in stock ("4 left" = the first 4 who asked), pickup closed. Names narrow the list ("Anna and Jonas shipped", "everything shipped except Lena"). Names are matched against the order list, and Cyrillic names said in Latin also match ("Oleg" = Олег). A phrase that is none of these makes no card: `Heard "…". Not an update I know.`
- **Who** (`server/fanout.ts`): shipped = open paid orders (unpaid ones are named as left out). Delay = open orders plus people who asked "where is my order" in the last 14 days, shown as `7 bought + 1 asked = 8`. Sold out / back = people who asked about that item and have no order for it.
- **Exact text per person**: name, their items, the tracking number if the order has one, in the customer's language (English, Ukrainian, Russian, taken from their own messages). Same fact, same words. The preview shows exactly what goes out.
- **Preview**: swipe through all N messages, one per page. Tap removes a person or puts them back. On someone we can't reach, tap = Remind me.
- **Send**: `Sending to 8 in 5s - double tap = cancel`. Cancel is a different gesture from Send. After 5 s the **server** sends, one by one. On a 429 it waits `retry_after` and tries the same person again. Any other error marks that one person "Not sent" and the rest still go out. The glasses can close or reload at any point after the tap: the server finishes, and it resumes an accepted send after its own restart. A message that was mid-call when the server died is marked "unknown, check the chat" and is not sent twice.
- **After**: `8 messaged - orders updated · Not sent: Lena` and `Remind me: Lena`, which puts a card in the list with her exact text, to send from the phone. "Shipped" marks every order she didn't remove as shipped, Lena's included.

### Voice

- The G2 microphone gives PCM, 16 kHz, signed 16-bit little-endian, mono, about 100 ms per event. The app numbers the buffers and posts them to `POST /api/voice/:session/pcm?seq=N` in ~300 ms pieces. The server orders them by `seq` and ignores repeats. A phrase is capped at 20 s.
- Speech-to-text is [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on the shop's own server, behind a `Transcriber` interface (`server/voice/transcriber.ts`). Tests use `FakeTranscriber`. Each phrase goes to whisper with the shop's item and customer names as a prompt.
- Audio is kept in memory for one phrase and dropped right after speech-to-text. It is never written to the database or sent anywhere.
- The same hold-to-talk on a reply's Edit screen turns the spoken text into the reply. One tap sends exactly that text.

Build it (macOS on Apple Silicon, no CMake needed):

```bash
git clone --depth 1 --branch v1.9.5 https://github.com/ggml-org/whisper.cpp.git ../whisper.cpp-v1.9.5
#   tag v1.9.5 = commit d1be6fde11ac6e0407606b4e42fe72d34add8037
npm run build-whisper -- ../whisper.cpp-v1.9.5 vendor/whisper       # clang, CPU + Accelerate, ~15 s
curl -L -o vendor/whisper/models/ggml-small-q5_1.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin
shasum -a 256 vendor/whisper/models/ggml-small-q5_1.bin
#   ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb  (190 MB, multilingual "small", 5-bit)
```

With CMake, the upstream build works too (`cmake -B build && cmake --build build --config Release`); point `WHISPER_CLI` at `build/bin/whisper-cli`. `npm test` runs the real-whisper test only when the binary and model are present, and skips it otherwise.

## Setup

Requirements: Node.js 22.18+ (it runs the TypeScript server directly) and macOS, Linux or Windows for the simulator.

```bash
npm ci --ignore-scripts     # no package needs an install script (see "Dependencies")
npm test                    # unit + HTTP tests, fake Telegram
npm run sim-check           # boots the simulator headless and checks the app end to end
npm run sim-orders          # day 2: fixture week -> add-order card -> one tap -> order + confirmation
npm run sim-batch           # day 3: voice "batch shipped" -> 9 customers -> preview -> Send / cancel (needs whisper.cpp, or --fake-stt)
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
curl -X POST http://127.0.0.1:8787/dev/fact -d '{"text":"batch shipped"}'   # same card as saying it, no microphone needed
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
| `WHISPER_CLI` / `WHISPER_MODEL` | whisper.cpp binary and model (default `vendor/whisper/...`; without them, voice is off) |
| `STT_LANGUAGE` | Language for speech-to-text: `en` (default), `uk`, `ru`, or `auto` |
| `WHISPER_THREADS` | CPU threads for whisper (default 4) |

The seller connects the bot in Telegram > Settings > Telegram Business > Chatbots. Telegram dropped the Premium requirement for Business bots in Bot API 10.0. The server's HTTPS origin goes into `app/app.json` (network whitelist).

## Measured (simulator, fake Telegram)

`npm run sim-batch` on an Apple M4 Mac mini, 23 Nov 2026 (`docs/probes/day3-measured.json`):

| Step | Time |
|---|---|
| Speech-to-text, "batch shipped." (0.7 s of audio), whisper.cpp small q5_1, CPU | 1.23-1.32 s |
| Release of the touchpad -> fan-out card on the glasses | 1.37 s |
| Tap Send -> all 8 sent | 5.02 s (5.00 s cancel window + 0.004 s for 8 sends) |
| Phrase end -> all 8 sent, with no time spent looking at the card | 6.4 s |

The other fixture phrases take 1.0-1.2 s each in whisper (`npm test`, `test/stt.test.ts`). The send time is the fake Bot API, which answers at once. Real Telegram adds one HTTPS round trip per customer, because the sends are sequential. The phone baseline (washing hands and writing 9 chats) is not measured yet: that is day 5.

![fan-out card](docs/probes/day3-02-card.png) ![result](docs/probes/day3-08-result-after-restart.png)

## What existed before 23 Nov 2026

No code. Before the build window we had only plans and research: the idea write-up, user notes, a reading of the Even Hub docs, and one throwaway check that Cyrillic renders in simulator 0.9.5. Everything in this repository was written from 23 Nov 2026 on. Open-source dependencies are listed below.

## Data and privacy

- The server stores what the order list needs: the customer's first name, username, Telegram chat id, message text and date, orders, and opt-outs. Data stays in one SQLite file on the shop's own server.
- The order confirmation tells the customer that the shop keeps messages to track orders, and that `STOP` stops updates.
- Nothing is sent without a tap on the glasses. The seller can disconnect the bot at any time in Telegram.
- The glasses app talks to one origin only, the shop's server (`app.json` whitelist, CORS on the server). It contains no API keys.
- Microphone: used only while the wearer holds the touchpad (on the list, to say an update; on Edit, to say a reply). The audio goes to the shop's own server, is turned into text there by whisper.cpp, and is dropped. It is never stored.
- Secrets come from environment variables. They are never logged and never committed.

## Limits (honest)

- Built and tested in the simulator only. We have no G2 hardware, and the simulator does not reproduce BLE timing or the locked-phone lifecycle.
- Simulator 0.9.5 does not draw the system exit dialog. It receives `shutDownPageContainer` and clears the display (see `docs/probes/PROBES.md`).
- No real Telegram traffic yet: everything runs against `FakeBotApi` until a bot token and test accounts exist.
- The microphone path is checked up to the server, not from a real G2. The simulator on this Mac has no input device, so `sim-batch` plays the microphone: it posts the fixture WAV (made with macOS `say`) as 100 ms PCM chunks to the same route the app uses. A real voice in a noisy studio will be harder than `say`.
- Facts are fixed rules in English, with some Ukrainian and Russian. Anything else is refused, not guessed. Speech-to-text runs with `STT_LANGUAGE=en` by default, and the language has to be set per shop.
- Speech-to-text is CPU-only in our build (no Metal), about 1.2 s per short phrase on an M4.
- Order detection uses rules: it reads one item per message, no quantities, and only the catalogue's aliases. Every match is a proposal that the seller confirms.
- Emoji are removed from the glasses text because the firmware font has none. The messages that go out are unchanged.
- No real seller has used it yet.

## Dependencies

Pinned exact versions, installed with `--ignore-scripts`:
`@evenrealities/even_hub_sdk` 0.0.16, `@evenrealities/evenhub-simulator` 0.9.5 (dev), `vite` 6.4.6 (dev), `typescript` 5.9.3 (dev), `@types/node` (dev).
Speech-to-text, not in npm and not committed: whisper.cpp v1.9.5 (MIT, built from source with `scripts/build-whisper.sh`), model `ggml-small-q5_1.bin` from the official `ggerganov/whisper.cpp` Hugging Face repo at revision `5359861c`, sha256 above (MIT, OpenAI Whisper weights).
`esbuild` (pulled in by Vite) declares a `postinstall` script. It is not needed: the platform binary comes as an optional dependency and works without it.
The server has no runtime dependencies. It uses `node:http` and `node:sqlite`.

## License

MIT © 2026 Elite Product LLC
