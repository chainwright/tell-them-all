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

### Every day: the questions that come in between ship days

Most of a seller's day is not ship day. It is "is it available?", "how much to Germany?", "when will mine ship?" and "any news?". Every incoming message becomes at most one card, and every draft is built only from facts the seller gave: her catalogue (stock, price), her shipping list (`fixtures/shop.demo.json` in the demo), her order list, and the updates she sent. `server/answers.ts` uses fixed rules, no LLM.

```
Jonas: "Hi! Is the blue mug still available?"
Your list: blue mug - 2 left
Reply via your chat: "Hi Jonas, yes, the blue mug is in stock - 2 left. Shall I keep one for you?"
> Send to Jonas   Edit   Later
```

- **Answered from her list**: stock ("2 left", "sold out"), price, stock and price in one reply, shipping rates and times, an honest no for places she listed as "no shipping", and "has mine shipped?" from the order list (with the tracking number if the order has one). The card shows the row of her list it used.
- **Missing fact = her answer, never a guess.** No stock count, no price, a place that is not in her shipping list, no ship date for an open order, a question from someone with no order. The card says what is missing (`Norway is not in your shipping list - answer by voice`) and drafts nothing. She holds the touchpad and says the reply, sees the exact text, then `Send / Say it again / Later`.
- **Asks again**: a customer who got an update and writes again ("any news?") gets `Anna asks again` / `You told Anna 14:02: "Hi Anna, your blue mug shipped today!"` / `Resend to Anna`. If the order shipped after she was told something else, the card offers the newer answer (`Send update to Tom`). If the question came before the update went out, the card says the update answered it, and `Done` is the first choice.
- **Off-list**: anything else ("can you make a custom mug?", "my mug arrived broken") is an exception card: `Answer by voice / Later / Done, no reply`. A problem report never gets an automatic answer.
- "Thanks!", "ok", "Дякую", a thumbs up: no card. STOP: no card, and no more updates.
- Facts change: a sent "blue mugs sold out" updates the stock sheet, and open cards are answered again, so no card still says "2 left".
- Language: English, Ukrainian or Russian, taken from the customer's own messages.

### One day, cleared from the glasses (`npm run sim-day`)

`fixtures/day4_day.json` is one shop day: 18 customer messages in English, Ukrainian and Russian, in two waves around "batch shipped". The script runs the real app in the simulator against the real server (fake Telegram, local whisper.cpp), and the seller clears everything from the glasses:

- **Morning, 10 messages, 9 cards** ("thank you!" makes none). Four answers from her list go out with one tap each: stock in English and Ukrainian, shipping in Russian, a price in Ukrainian. Two answers are by voice: Norway is not in her shipping list, and a custom-mug request. One order is added and confirmed. One "when will mine ship?" has no ship date yet, so she taps Later. Дмитрий asks about shipping and then about the blue mug before she answers: that is two cards, and neither question is lost.
- **Midday**: she holds and says "batch shipped". The card shows the 5 paid open orders. She opens the preview, goes back twice to the list (the update stays as a draft row), opens it again and sends.
- **Afternoon, 8 messages**: three "any news?" / "has mine shipped??" become ask-again cards with Resend. There is one new order, a price that is missing from her list (she answers by voice), and a sold-out answer in Ukrainian. "Спасибо!" and STOP make no card. The question she put off in the morning now says `Your update at 09:18 answered it`, and she taps Done.
- **End**: `Nothing waiting`. On the first card the script also walks back one step at a time: Edit, double tap back to the card, the OS menu to Privacy, double tap back to that same card, double tap to the list.

Every sent text is checked against the card it came from. A tap sends the card's own draft. A voice answer sends exactly the text the glasses showed: whisper heard "The espresso cup is €15." and that is what went out. No draft has a number that is not in her facts. Result of the run (`docs/probes/day4-day.json`): 18 messages, 16 cards cleared, 19 messages sent (including the 5 updates), 68 simulator inputs for the whole day (that includes moving the highlight and the back-walk), 84 s of wall time. Voice answers took 5.1-7.6 s each, from tapping "Answer by voice" to sent. That includes speaking the answer in real time (2.2-4.3 s of audio) and speech-to-text.

| Morning list | Answer from her list | Not in her list | Voice answer, exact text | Asks again | Answered by the update |
|---|---|---|---|---|---|
| ![](docs/probes/day4-01-morning-list.png) | ![](docs/probes/day4-02-answer-stock.png) | ![](docs/probes/day4-06-exception-shipping.png) | ![](docs/probes/day4-07-voice-answer-preview.png) | ![](docs/probes/day4-16-ask_again-status.png) | ![](docs/probes/day4-18-ask_again-status-answered.png) |

**No dead ends.** `test/day4-screens.test.ts` walks every screen reachable from the list with every input. From each screen, double tap gets back to the list in at most 3 steps (on the 5 s countdown it cancels first). Every list item does something. Later, Done and Remind me always lead to an action. The walk found these dead ends, now fixed: cards for customers we can't reach, and Remind cards, had only "Later" and could never be closed (now `Done, told from phone`, and her own reply in that chat closes them too). Privacy opened from a card went back to the list instead of the card. Tapping an unreachable person in the preview gave no feedback. The Edit and Say screens ignored a tap. Running the day found one more: a second question from the same customer used to replace the first one on the card.

### Matching, measured

`npm run measure` feeds hand-labelled customer messages through the same webhook path as Telegram and compares what the server made of each one with the label (`docs/probes/day4-matching.json`). "Matched" means the server drafted something on its own (an answer from the list, a resend, an order card). Precision: of those drafts, how many were the right kind of reply. Recall: of the messages that should get a draft, how many got the right one.

| Set | Exact outcome | Matching precision | Matching recall | Needed her, got an automatic draft | Needed her, got no card | Invented numbers |
|---|---|---|---|---|---|---|
| 60 messages, first run before any tuning | 53/60 | 32/35 = 0.91 | 32/33 = 0.97 | 3 | 0 | 0 |
| Same 60 after the fixes (tuned on this set) | 56/60 | 33/33 = 1.00 | 33/33 = 1.00 | 0 | 0 | 0 |
| 20 held out, written after the fixes, measured once | 17/20 | 10/10 = 1.00 | 10/12 = 0.83 | 0 | 0 | 0 |

- The 60 messages (`fixtures/day4_messages.json`) are one shop week in English, Ukrainian and Russian: stock, price, shipping, order status, ask-again, orders, thanks, STOP, and off-list questions. We labelled them by the product rule before running the matcher. Several are hard on purpose.
- The first run had three wrong automatic drafts: "Do you have anything in yellow?" was answered with the stock of the green vase from the customer's earlier message; "The tracking link doesn't work" got a resend of "shipped"; "I'll take a look later" became an order card. The fixes are general rules, not phrase patches: an item from an earlier message is used only when the new message points back at it ("is **it** still available?"), problem reports always go to the seller, and "I'll take…" without an item is not an order.
- The second row is optimistic because the rules were tuned on that set. The held-out row is the honest one. Its misses all make an exception card instead of a draft (the seller answers herself), and none is a wrong automatic draft: "Чи є ще зелені вази?" (a plural form that is not in the catalogue's word list), "Скільки ще чекати?" (how much longer, with no "ship" word), "Спасибо, жду" (an extra card for a thank-you).
- `npm test` keeps the safety lines at zero on both sets (no wrong automatic draft, nothing dropped, no number in a draft that is not in her facts) and fails if precision or recall falls below 0.95 on the 60.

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
npm run sim-orders          # orders: fixture week -> add-order card -> one tap -> order + confirmation
npm run sim-batch           # one-to-many: voice "batch shipped" -> 9 customers -> preview -> Send / cancel (needs whisper.cpp, or --fake-stt)
npm run measure             # matching: hand-labelled messages -> matching precision / recall (docs/probes/day4-matching.json)
npm run sim-day             # one shop day, 18 messages, cleared from the glasses (needs whisper.cpp, or --fake-stt)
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
| `PUBLIC_URL` | Required with a token: the server's HTTPS origin, the same as `backendOrigin` in `tta.config.json` |
| `ALLOWED_ORIGINS` | CORS origins of the glasses app, comma separated |
| `DB_PATH` | SQLite file (default `data/tell-them-all.sqlite`) |
| `CATALOGUE_PATH` | The seller's items, the words customers use for them, and optionally stock, price and the Ukrainian / Russian name (default `data/catalogue.json`; without it, order detection is off) |
| `SHOP_PATH` | Her shipping list: places, rates and times as she wrote them, and places she does not ship to (default `data/shop.json`; without it, every shipping question goes to her) |
| `WHISPER_CLI` / `WHISPER_MODEL` | whisper.cpp binary and model (default `vendor/whisper/...`; without them, voice is off) |
| `STT_LANGUAGE` | Language for speech-to-text: `en` (default), `uk`, `ru`, or `auto` |
| `WHISPER_THREADS` | CPU threads for whisper (default 4) |

The seller connects the bot in Telegram > Settings > Telegram Business > Chatbots. Telegram dropped the Premium requirement for Business bots in Bot API 10.0.

### Backend domain (store build)

The glasses app talks to one origin only. It is set once in `tta.config.json`:

| Key | Value | Used by |
|---|---|---|
| `backendOrigin` | `https://tellthemall.automate-ai.live` | `app/app.json` network whitelist (`npm run manifest` writes it), the default server address of `npm run build`, and the server's `PUBLIC_URL` |
| `devBackendOrigin` | `http://127.0.0.1:8787` | `npm run dev`, the simulator scripts |

- The Even Hub rules want full HTTPS origins with no wildcards and no paths; `npm test` checks the config and that `app/app.json` whitelists exactly `backendOrigin`.
- The server refuses to start with a real `TELEGRAM_BOT_TOKEN` unless `PUBLIC_URL` is that HTTPS origin (Telegram's webhook needs HTTPS too). TLS is terminated in front of the Node server (any reverse proxy).
- In the store build the phone page shows the server address read-only: it can only be the whitelisted one.
- The domain is not live yet: pointing it at a running server is the owner's step (see "Limits").

## Measured (simulator, fake Telegram)

`npm run sim-batch` on an Apple M4 Mac mini, 23 Nov 2026 (`docs/probes/day3-measured.json`):

| Step | Time |
|---|---|
| Speech-to-text, "batch shipped." (0.7 s of audio), whisper.cpp small q5_1, CPU | 1.23-1.32 s |
| Release of the touchpad -> fan-out card on the glasses | 1.37 s |
| Tap Send -> all 8 sent | 5.02 s (5.00 s cancel window + 0.004 s for 8 sends) |
| Phrase end -> all 8 sent, with no time spent looking at the card | 6.4 s |

The other fixture phrases take 1.0-1.2 s each in whisper (`npm test`, `test/stt.test.ts`). The send time is the fake Bot API, which answers at once. Real Telegram adds one HTTPS round trip per customer, because the sends are sequential. The phone baseline (washing hands and writing 9 chats) is not measured yet.

![fan-out card](docs/probes/day3-02-card.png) ![result](docs/probes/day3-08-result-after-restart.png)

## How this was built

- **Before 23 Nov 2026 (no code).** Research and plans only, kept outside this repository: a reading of the contest rules and the Even Hub docs (18 Nov), SDK notes (18-19 Nov), a trend brief and a demand-research note (18-19 Nov), the idea write-up and four rounds of idea reviews (18-19 Nov), user notes ("who is the seller, what hurts", 19 Nov), a build plan (19 Nov), and one screenshot from simulator 0.9.5 that checked Cyrillic renders (18 Nov). None of these files is code, and none of them is in this repository.
- **From 23 Nov 2026.** All code, tests, fixtures, scripts and screenshots in this repository were written from 23 Nov 2026 on, in this repository. The commit history is the record: `git log --format='%h %ad %s' --date=iso`.
- The first twelve commits (68c2205 to b206f09) landed between 14:21 and 15:21 UTC on 23 Nov. Several of their messages say "Day 2", "Day 3" or "day4": those were stages of the build plan, not calendar days. Later commits use plain subjects. History is not rewritten.
- Open-source dependencies are listed under "Dependencies".

## Data and privacy

- The server stores what the order list needs: the customer's first name, username, Telegram chat id, message text and date, orders, and opt-outs. Data stays in one SQLite file on the shop's own server.
- The order confirmation tells the customer that the shop keeps messages to track orders, and that `STOP` stops updates.
- Nothing is sent without a tap on the glasses. The seller can disconnect the bot at any time in Telegram.
- The glasses app talks to one origin only, the shop's server (`backendOrigin` in `tta.config.json`, the `app.json` whitelist, CORS on the server). It contains no API keys.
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
- Shipping times and prices go out exactly as the seller wrote them in her list. A Russian reply can therefore say "3-5 days" in English, until she writes that row in Russian.
- Daily questions use rules too. A word form that is not in the catalogue's list ("зелені вази") or a question without the usual words ("how much longer?") becomes a card for the seller, not a draft. Matching was measured on our own hand-labelled messages, not on a real shop's chats.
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
