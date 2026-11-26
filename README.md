# Tell-them-all

For one-person shops that sell through Telegram. Say one phrase on Even Realities G2 glasses ("batch shipped") and every customer the app can reach gets their own exact message, in their own language; the ones it can't reach are named and put in your list to tell. Every message is drawn in full on the glasses before Send can be picked, nothing goes to a customer without a Send tap from the paired app (the one exception: the shop bot's one-line answer to `/start`), and every send waits 5 s for a double tap to cancel.

**Who it is for, and what is not there yet.** A person who makes and sells things alone (ceramics, candles, baking, 3D prints), takes orders in Telegram chats, and answers "is it still available?" and "has mine shipped?" with their hands busy. We have no named seller: nobody outside our team has used it, and the picture of that day comes from our desk research of 18-19 Nov (what sellers post about their day, much of it read second-hand), not from an interview. Everything below was built and tested in the Even Hub simulator with a fake Telegram, plus one run on a real Telegram Business connection with our own accounts (see "What ran live"). No G2 hardware, no real customer, no real microphone yet.

**Demo video (1:56):** https://youtu.be/ckpQBYfiy6w. The people, their view and the voices in it are AI-generated; the glasses display is a real recording of the Even Hub simulator, composited into the shot; the Telegram chats are mock-ups of our test run.

Entry for the Even Realities "Heads Up" hackathon (DoraHacks, 23–29 Nov 2026). Track 01 Messaging & News, plus Best Telegram integration.
Author: Elite Product LLC.

**Live server:** `https://tellthemall.149-248-46-73.sslip.io` with the real shop bot [@TellThemAllDemoBot](https://t.me/TellThemAllDemoBot) (webhook set, 25 Nov 2026). Send `/start` to the bot and the server answers with one line on where updates come and how STOP works. The glasses side runs in the Even Hub simulator against that server (`npm run sim-live`, see "Live server"). The changes made in this repository after commit a7f8b66 (Later before Send, STOP / START, the refusals, messages without text, the token link) have not been deployed to that server yet: they are in the code and in the local runs only.

**What ran live, exactly as it happened** (`devlog/LIVE_RUN_2026-11-25.md`). On 25 Nov 2026 we went once through a real Telegram Business connection. The seller was our own account, the two customers (one writing English, one Ukrainian) were two more accounts of ours, the glasses were the Even Hub simulator, and the "voice" was the recorded macOS `say` file `fixtures/voice/batch_shipped.wav` fed in as the microphone. An order from each customer, STOP from customer B and "batch shipped" went through, and the run found three bugs. Afterwards, the local simulator checks were started on the same machine while that live simulator session was still open. They attached to it instead of to their own local server, and their scripted taps approved the reminder card for B through the live server: **one extra message (the "shipped" note) reached customer B after B had said STOP**. Fixed in cf64569: a reminder card can no longer send anything, and the simulator scripts refuse to start when their ports are already in use. Nobody outside our team has checked any of this.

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
- The glasses show one card at a time. The page carries our own action list (`Later` / `Send to Anna` / `Edit`). The OS contextual menu only holds secondary items (`Check for new messages`, `Privacy`).
- **Send what you saw.** Send and add-order carry the exact text the glasses drew (`shown`); the server refuses if its draft changed since (a newer message, new stock), and the glasses show the fresh card with `Anna's reply changed - look again`. A fan-out Send carries every message shown, and is refused if one differs or one more would go out.
- **Nothing approvable is cut.** A draft that does not fit one screen is split into pages (`1/2 · tap or swipe = more`), and Send is on the last page. Only the customer's own quote may be shortened. A fan-out card names every recipient, and Send appears only after every message was on screen (swipe through all, then a summary page with `Send to 8`).
- **A tap that names no row never sends, and nothing asks twice.** Simulator 0.9.5 reports a tap on the first row with no row index (`docs/probes/PROBES.md`; not checked on a G2). So wherever a row sends, row 1 is `Later` and Send is row 2: a tap on Send always names its row, and a tap that names none can only put the card off. A reply is: open the card, swipe down to `Send to Anna`, tap. Until round 2 of our reviews Send was row 1 and every reply went through a second screen, `Send to Anna? tap = yes`; that screen is gone (`test/one-input.test.ts`). The number of inputs is the same (a swipe took the place of the second tap); what went is one screen per reply.
- **One-to-one Send has the same 5 s cancel window as a fan-out**, held by the server: `Sending to Anna in 4s · double tap = cancel`.
- **Never twice.** Each approved message (card + exact text) has its own key and is sent at most once. A Telegram call that does not answer (timeout, dropped connection) marks the card `Check chat`: it may have gone out, so it is never sent again on its own; the seller looks in her chat and taps `Done, it went out`. Only a definite refusal from Telegram (4xx) can be tried again.
- Double tap goes back one step. On the root list, double tap calls `shutDownPageContainer(1)` (the system exit dialog).
- Every action carries a client id, and the server applies each id at most once. If the WebView reloads in the middle of a send, the app retries with the same id and the customer still gets one message.
- State (screen, last cards, a pending action) is kept in `localStorage`, so a reload comes back on the same screen. In the simulator runs the first frame was never black; one still of our live run (08) is a blank frame, and we do not know why.

### Reaching a customer (who gets what, and why)

| Channel | When | How |
|---|---|---|
| `chat` | The customer wrote to the seller in the last 24 h and the Business bot has the reply right | `sendMessage` with `business_connection_id`, sent from the seller's own account |
| `bot` | Otherwise, if the customer opened the shop bot through the link in the order confirmation | `sendMessage` from the shop bot |
| `phone` | Neither | Not sent. The card names the person and the reason ("can't message from here (no message from them in 24 h)"), and a "tell from your phone" card with the exact text is put in the list, so nobody is dropped or counted as told silently |

A customer who replies `STOP` (just that word, or `стоп` / `unsubscribe`) gets no update on any channel, and nothing else that is not an answer to them: no resend of an earlier update (an ask-again card loses its `Resend`), no order confirmation, no reply to a question they asked before the STOP. Those cards say `Said STOP, so nothing goes out from here` and leave it to the seller's phone. A question they send after STOP can still be answered from the glasses. STOP stays STOP: opening the bot again (`/start`) changes nothing, and the bot answers `You said STOP on 25 Nov … To get them again, send START.` Only the word `START` turns updates back on.

### Orders from the chats

The seller's own Telegram chats are the order list. There is no order form and no sign-up.
- `server/orders.ts` uses fixed rules, no LLM. It looks for "I'll take …", "I'd like to order …", "беру / візьму …" and payments ("paid", "оплатил(а)", "оплатила", "переказала", including a payment-screenshot caption), and matches the item against the seller's catalogue (`fixtures/catalogue.demo.json`: names plus the words customers use).
- These are not orders: questions ("is the blue mug available?"), promises ("will pay tomorrow", "оплачу завтра", "haven't paid yet"), and "take" with no product ("I'll take a nap").
- Each match becomes one add-order card: `Anna: "paid"` / `Add to orders: blue mug` / `Anna says: paid - check your bank`, with `Add order, paid · tell Anna` / `Add, not paid yet · tell Anna` / `Later`. **"Paid" is the customer's claim until the seller picks it**: an order goes on the list as paid only when she says so. A later "I paid" for an order already on the list makes a `Says paid` card (`Mark paid` / `Not paid yet`), never a change by itself.
- The confirmation (in the customer's language) says what was noted, carries the "get updates" link to the shop bot (`t.me/<bot>?start=<token>`: a random token made once per customer, not their Telegram chat id, so the link shows nothing about them on the glasses or in the chat), one short line on why the shop keeps the messages, and STOP. It does not say "paid". If Anna said "paid" after "I'll take…", her card is updated, not duplicated.
- A confirmed order takes one off the stock count she gave (at 0 the item is sold out), and open answers are drafted again, so two customers are not both told "2 left".
- `GET /api/orders` returns the open orders with each customer's channel and the split line for a fan-out: `4 from your Telegram, 1 from your shop bot, 1 you tell from your phone`.

### One sentence, every waiting customer ("batch shipped")

Hold the touchpad on the list and say the update, or tap the last row (`Say an update to everyone`), speak, and tap again. The glasses show who gets what:

```
Nothing sent yet. Heard: "batch shipped."
Shipped today: 9 paid orders
To: Anna, Jonas, Priya, Sara, Tom, Marta, Олег, Марія
Not sent: Lena - you tell from your phone
Tracking number: Priya only · 8 go without one
> See all 9 messages   Later
```

The card says first that nothing has gone out. With fewer names it also shows one message as the customer gets it (`e.g. "Hi Anna, your speckled bowl shipped today!"`); the example is left out when the card would not fit one screen with it, never a name. The action list sits right under the text.

- **Facts** (`server/facts.ts`, fixed rules, no LLM): shipped, delay ("the kiln broke, orders ship Monday": the day, and the reason only if she said it), sold out, back in stock ("4 left" = the first 4 who asked), pickup closed. Names narrow the list ("Anna and Jonas shipped", "everything shipped except Lena"). Names are matched against the order list, and Cyrillic names said in Latin also match ("Oleg" = Олег). **A name never widens the list**: a first name two customers share is shown on the card for both, left out (`2 customers called Anna - tap if this one`), and the seller puts back the right one in the preview. **An item narrows the list the same way**: "the blue mugs shipped" goes only to the paid blue mug orders (`Shipped today: 2 paid blue mug orders · other items not included: 7`) and marks only those orders shipped; "everything shipped except the blue mug" leaves them out and open. **What it cannot match, it refuses**: "the red plates shipped", "except the teapot", "everyone in Germany", a name that is not a customer. No update is made, and the glasses say which words: `I can't tell who "red plates" means … Nobody was picked.` **A correction or a "not" is never turned into an update**: "orders ship Tuesday, not Monday" used to draft Monday; now "not", "I said…", "actually", "didn't ship" or two different days refuse with `That sounds like a correction or a "not", and I won't guess which part is true. Nothing was drafted.` (an exclusion like "but not Lena" and a reason after "because" are not corrections). The app does not edit or correct a message that already went out: she does that from her phone. A phrase that is no update at all makes no card either: `Heard "…". Not an update I know.`
- **Who** (`server/fanout.ts`): shipped = open paid orders (unpaid ones are named as left out). Delay = open orders plus people who asked "where is my order" in the last 14 days, shown as `7 bought + 1 asked = 8`. Sold out / back = people who asked about that item and have no order for it.
- **Exact text per person**: name, their items, the tracking number if the order has one, all in the customer's language (see "Language"). Same fact, same words. The preview shows exactly what goes out, never cut.
- **Preview**: swipe through all N messages, one per page, then a summary page: `You saw all 9 messages. Goes to 8: …` with `Later` / `Send to 8`. Tap leaves a person out or puts them back (`tap = leave Tom out`). On someone we can't reach, tap = Remind me.
- **Send**: `Sending to 8 in 5s - double tap = cancel`. Cancel is a different gesture from Send. After 5 s the **server** sends, one by one. On a 429 it waits `retry_after` and tries the same person again. A definite refusal from Telegram (any other 4xx) marks that one person "Not sent" and the rest still go out. **No answer is not a refusal**: a timeout, a dropped connection or a 5xx may have gone out, so that person is marked `Not sure it reached Tom - check the chat`, gets a `Check chat` card with no Send on it, and is never sent again on its own (the same rule as a one-to-one Send). The glasses can close or reload at any point after the tap: the server finishes, and it resumes an accepted send after its own restart. A message that was mid-call when the server died is "check the chat" too.
- **After**: `8 messaged - orders updated · Not sent: Lena · Lena is in your list to tell from your phone`. Everyone a fan-out did not reach gets a `Tell from phone` card with their exact text automatically, so nobody is counted as told who was not; someone it may have reached gets `Check chat` instead (`… · Check chat: Tom`). "Shipped" marks every order she didn't leave out as shipped (the parcel did go), Lena's included.

### Tracking numbers

- Paste the courier's list on the phone page, or send it to your own shop bot in Telegram (forwarding works too): one line per parcel, `Tom RR123456785UA`, `Олена — ТТН 20450012345678`, `@anna_k LV987654321UA`.
- Each line is matched to a customer with an open order by first name (Latin or Cyrillic) or @username. A name two customers share is not guessed: the answer says `Anna: 2 customers have this name - write their @username`. Unknown names and lines without a number are said back too. The shop bot answers with what it added.
- The "shipped" message then ends with that customer's own number (`Tracking: …` / `Трек-номер: …`); open drafts are written again when numbers come in, and the card says it in one plain line: `No tracking numbers yet · add them on your phone`, `Tracking number: Tom only · 4 go without one`, `No tracking number yet: Lena · 4 have one`, or `Tracking number in every message`.
- Routes: `POST /api/tracking {"text": "…"}` (phone page); the seller's own messages to the shop bot (`server/tracking.ts`).

### Every day: the questions that come in between ship days

Most of a seller's day is not ship day. It is "is it available?", "how much to Germany?", "when will mine ship?" and "any news?". Every incoming message becomes at most one card, and every draft is built only from facts the seller gave: her catalogue (stock, price), her shipping list (`fixtures/shop.demo.json` in the demo), her order list, and the updates she sent. `server/answers.ts` uses fixed rules, no LLM.

```
Jonas: "Hi! Is the blue mug still available?"
Your list: blue mug - 2 left
You send from your Telegram: "Hi Jonas, yes, the blue mug is in stock - 2 left. Shall I keep one for you?"
  Later   > Send to Jonas   Edit
```

- **Answered from her list**: stock ("2 left", "sold out"), price, stock and price in one reply, shipping rates and times, an honest no for places she listed as "no shipping", and "has mine shipped?" from the order list (with the tracking number if the order has one). The card shows the row of her list it used.
- A question with delivery in it ("скільки коштує … з доставкою в Краків?") is a shipping question in every case of the word, not a price-only draft, and the place is named whole (`Kraków is not in your shipping list`, `New Zealand …`).
- **Missing fact = her answer, never a guess.** No stock count, no price, a place that is not in her shipping list, no ship date for an open order, a question from someone with no order. The card says what is missing (`Norway is not in your shipping list - answer by voice`) and drafts nothing. She taps (or holds) and says the reply, sees the exact text, then `Later / Send / Say it again`.
- **Asks again**: a customer who got an update and writes again ("any news?") gets `Anna asks again` / `You told Anna 14:02 (Resend sends it again): "Hi Anna, your blue mug shipped today!"` / `Resend to Anna`. If the order shipped after she was told something else, the card offers the newer answer (`Send update to Tom`). If the question came before the update went out, the card says the update answered it, and `Done` is the first choice.
- **Off-list**: anything else ("can you make a custom mug?", "my mug arrived broken") is an exception card: `Answer by voice / Later / Done, no reply`. A problem report never gets an automatic answer.
- **A yes to her own question is never dropped.** The stock answer ends with "Shall I keep one for you?". "Sure!", "ok", "так, будь ласка", "да" as the next message makes a reserve card: `Add to orders: blue mug` / `Yes to your "Shall I keep one for you?"`, and one tap puts the mug on the order list (not paid), takes one off the stock count and tells the customer. A yes to any other question of hers ("Shall I tell you when it's back?") is a card for her to answer.
- **A voice note, photo, sticker or file with no text is a card too**: `Anna sent a voice note. It can't be shown on the glasses - open your phone.` with `Done, answered from phone` / `Later`. The file itself is never downloaded or processed; the customer is counted as waiting, and her own reply from the phone closes the card. A photo with a caption is read by its caption.
- "Thanks!", "ok", "Дякую", a thumbs up with no question of hers before it: no card. STOP: no card, and no more updates.
- Facts change: a sent "blue mugs sold out" updates the stock sheet, and open cards are answered again, so no card still says "2 left".

### Language

- Everything a customer gets follows the customer's language: English, Ukrainian or Russian, taken from their own messages, or set by the seller for that customer (`POST /api/customers/:chatId/lang {"lang": "uk"}`, `null` = from their messages again).
- That covers every text: answers from her list, the order confirmation with its privacy / STOP line, the shop bot's answer to `/start`, fan-out messages (items by her own Ukrainian / Russian names, `Трек-номер`), and the plain holding reply. `test/language.test.ts` checks that no English word is left inside a Ukrainian or Russian text (links, STOP, currency codes and tracking numbers aside).
- Shipping times are translated when they are plain numbers (`3-5 days` -> `3–5 днів` / `3–5 дней`); a time written only in English ("about a week") is not drafted into a Ukrainian or Russian reply: the card asks her instead (`Germany: the time is only in English in your list`). `daysUk` / `daysRu` in her shipping list give her own wording.
- Ukrainian greetings use the vocative where the form is sure (`Добрий день, Олено!`, `Маріє`, `Олю`); for any other name the greeting leaves the name out (`Добрий день!`) rather than get it wrong.
- Speech-to-text detects the language of each phrase (`auto`) unless the seller sets one (`POST /api/settings {"sttLanguage": "uk"}`, or `STT_LANGUAGE` on the server).

### One day, cleared from the glasses (`npm run sim-day`)

`fixtures/day4_day.json` is one shop day: 18 customer messages in English, Ukrainian and Russian, in two waves around "batch shipped". The script runs the real app in the simulator against the real server (fake Telegram, local whisper.cpp), and clears everything with the glasses' own inputs, in the seller's place: taps, swipes, holds, and recorded voice files for what she says:

- **Morning, 10 messages, 9 cards** ("thank you!" makes none). Five answers from her list go out after a swipe down to Send, one tap and the 5 s window: stock in English, Ukrainian and Russian, shipping in Russian (`3–5 дней`), a price in Ukrainian. Two answers are by voice: Norway is not in her shipping list, and a custom-mug request. Sara says she paid; the seller checks and adds the order as paid, and the confirmation goes out. One "when will mine ship?" has no ship date yet, so she taps Later. Дмитрий asks about shipping and then about the blue mug before she answers: that is two cards, and neither question is lost.
- **Midday**: she holds and says "batch shipped". The card shows the 5 paid open orders, every name. She opens the preview, goes back twice to the list (the update stays as a draft row), opens it again, swipes through all 5 messages to the summary and sends.
- **Afternoon, 8 messages**: three "any news?" / "has mine shipped??" become ask-again cards with Resend. There is one new order (not paid yet), a price that is missing from her list (she answers by voice), and a sold-out answer in Ukrainian. "Спасибо!" and STOP make no card. The question she put off in the morning now says `Your update at … answered it`, and she taps Done.
- **End**: `Nothing waiting`. On the first card the script also walks back one step at a time: Edit, double tap back to the card, the OS menu to Privacy, double tap back to that same card, double tap to the list.

Every sent text is checked against the card it came from. Send sends the card's own draft, as shown. A voice answer sends exactly the text the glasses showed: whisper heard "The espresso cup is €15." and that is what went out. No draft has a number that is not in her facts. Result of our run on 25 Nov 2026 with this flow (`docs/probes/day4-day.json`, M4 Mac mini, fake Telegram, whisper.cpp with `auto` language): 18 messages, 16 cards cleared, 19 messages sent (including the 5 updates), 75 simulator inputs for the whole day (moving the highlight and the back-walk included; it was 74 with the "Send to …?" screen, so the count did not go down: one tap became one swipe), 200 s of wall time. An answer from her list took 5.7-5.8 s from opening the card to sent, 5 s of it the cancel window. Adding an order took 6.1-6.3 s. Voice answers took 11.2-13.9 s each, from picking "Answer by voice" to sent: the recorded phrase played in real time (2.2-4.3 s, the length of the three WAV files), speech-to-text, and the 5 s window.

| Morning list | Answer from her list | Not in her list | Voice answer, exact text | Asks again | Answered by the update |
|---|---|---|---|---|---|
| ![](docs/probes/day4-01-morning-list.png) | ![](docs/probes/day4-06-answer-shipping.png) | ![](docs/probes/day4-07-exception-shipping.png) | ![](docs/probes/day4-08-voice-answer-preview.png) | ![](docs/probes/day4-18-ask_again-status.png) | ![](docs/probes/day4-20-ask_again-status-answered.png) |

| Later first, Send second | 5 s to cancel | An order that says "paid" (page 1 of 2) | Every name, preview first | After all messages: Send | Long list: 5 full rows |
|---|---|---|---|---|---|
| ![](docs/probes/day4-02-answer-stock.png) | ![](docs/probes/day4-05-countdown.png) | ![](docs/probes/day4-09-add_order.png) | ![](docs/probes/day4-14-fanout-card.png) | ![](docs/probes/day4-15-fanout-summary.png) | ![](docs/probes/day4-17-afternoon-list.png) |

**No dead ends.** `test/day4-screens.test.ts` walks every screen reachable from the list with every input. From each screen, double tap gets back to the list in at most 3 steps (on the 5 s countdown it cancels first). Every list item does something. Later, Done and Remind me always lead to an action. The walk found these dead ends, now fixed: cards for customers we can't reach, and Remind cards, had only "Later" and could never be closed (now `Done, told from phone`, and her own reply in that chat closes them too). Privacy opened from a card went back to the list instead of the card. Tapping an unreachable person in the preview gave no feedback. The Edit and Say screens ignored a tap. Running the day found one more: a second question from the same customer used to replace the first one on the card.

### Matching, measured

`npm run measure` feeds hand-labelled customer messages through the same webhook path as Telegram and compares what the server made of each one with the label (`docs/probes/day4-matching.json`). "Matched" means the server drafted something on its own (an answer from the list, a resend, an order card). Precision: of those drafts, how many were the right kind of reply. Recall: of the messages that should get a draft, how many got the right one.

| Set | Exact outcome | Matching precision | Matching recall | Needed her, got an automatic draft | Needed her, got no card | Invented numbers |
|---|---|---|---|---|---|---|
| 60 messages, our first run before any tuning (cannot be re-run: the rules changed) | 53/60 | 32/35 = 0.91 | 32/33 = 0.97 | 3 | 0 | 0 |
| Same 60 after the fixes (tuned on this set) | 56/60 | 33/33 = 1.00 | 33/33 = 1.00 | 0 | 0 | 0 |
| 20 held out, written after the fixes, measured once | 17/20 | 10/10 = 1.00 | 10/12 = 0.83 | 0 | 0 | 0 |

- The 60 messages (`fixtures/day4_messages.json`) are one shop week in English, Ukrainian and Russian: stock, price, shipping, order status, ask-again, orders, thanks, STOP, and off-list questions. We labelled them by the product rule before running the matcher. Several are hard on purpose.
- The first run had three wrong automatic drafts: "Do you have anything in yellow?" was answered with the stock of the green vase from the customer's earlier message; "The tracking link doesn't work" got a resend of "shipped"; "I'll take a look later" became an order card. The fixes are general rules, not phrase patches: an item from an earlier message is used only when the new message points back at it ("is **it** still available?"), problem reports always go to the seller, and "I'll take…" without an item is not an order.
- The second row is optimistic because the rules were tuned on that set. The held-out row is the honest one. Its misses all make an exception card instead of a draft (the seller answers herself), and none is a wrong automatic draft: "Чи є ще зелені вази?" (a plural form that is not in the catalogue's word list), "Скільки ще чекати?" (how much longer, with no "ship" word), "Спасибо, жду" (an extra card for a thank-you).
- Re-run on 25 Nov 2026, on a clean clone of cf64569 during our second review round and again by us after the changes of that day (a yes to our own question, shipping words, messages without text): the same numbers on both sets (56/60; held out 17/20, precision 10/10, recall 10/12, 0 wrong automatic drafts, 0 dropped, 0 invented numbers).
- `npm test` keeps the safety lines at zero on both sets (no wrong automatic draft, nothing dropped, no number in a draft that is not in her facts) and fails if precision or recall falls below 0.95 on the 60.

### Voice

- The G2 microphone gives PCM, 16 kHz, signed 16-bit little-endian, mono, about 100 ms per event (per the Even Hub docs; no `audioEvent` has arrived in any of our runs, because the simulator on our Mac has no input device). The app numbers the buffers and posts them to `POST /api/voice/:session/pcm?seq=N` in ~300 ms pieces. The server orders them by `seq` and ignores repeats. A phrase is capped at 20 s.
- Speech-to-text is [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on the shop's own server, behind a `Transcriber` interface (`server/voice/transcriber.ts`). Tests use `FakeTranscriber`. Each phrase goes to whisper with the shop's item and customer names as a prompt.
- The audio of one phrase is held in memory, written to a temporary WAV file for whisper.cpp, and that file is deleted right after speech-to-text (`server/voice/transcriber.ts`; a process killed in between would leave it in the system temp folder). It never goes into the database or off the shop's server.
- The same hold-to-talk on a reply's Edit screen turns the spoken text into the reply; Send sends exactly that text.
- Voice works by tap too, not only by long press (the docs call long press an enhancement, and some firmware lets the OS claim it): the last list row `Say an update to everyone` and every voice screen take `tap = start talking`, tap again = done.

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
npm run sim-orders          # orders: fixture week -> add-order card -> swipe to "Add order", tap -> order + confirmation
npm run sim-batch           # one-to-many: voice "batch shipped" -> 9 customers -> preview -> Send / cancel (needs whisper.cpp, or --fake-stt)
npm run measure             # matching: hand-labelled messages -> matching precision / recall (docs/probes/day4-matching.json)
npm run sim-day             # one shop day, 18 messages, cleared from the glasses (needs whisper.cpp, or --fake-stt)
npm run sim-live            # the simulator against the live server and the real bot (needs TTA_KEY, see "Live server")
npm run probes              # platform probes, results in docs/probes/PROBES.md
npm run demo                # everything local with the simulator window, fake Telegram, no credentials
sh tools/public_export.sh ../tell-them-all-public   # a clean public copy in a new folder, then a check for names, ids, secrets (see "How this was built")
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
| `STT_LANGUAGE` | Language for speech-to-text: `auto` (default), `en`, `uk` or `ru`; the seller's setting from the phone page (`POST /api/settings`) wins |
| `WHISPER_THREADS` | CPU threads for whisper (default 4) |

Business Mode has to be on for the bot first (@BotFather > the bot > Bot Settings > Business Mode; `getMe` then says `can_connect_to_business: true`). The seller connects the bot in Telegram > Settings > Telegram Business > Chatbots. Telegram dropped the Premium requirement for Business bots in Bot API 10.0.

### Backend domain (store build)

The glasses app talks to one origin only. It is set once in `tta.config.json`:

| Key | Value | Used by |
|---|---|---|
| `backendOrigin` | `https://tellthemall.149-248-46-73.sslip.io` (the live server) | `app/app.json` network whitelist (`npm run manifest` writes it), the default server address of `npm run build`, the default target of `npm run sim-live`, and the server's `PUBLIC_URL` |
| `devBackendOrigin` | `http://127.0.0.1:8787` | `npm run dev`, the simulator scripts |

- The Even Hub rules want full HTTPS origins with no wildcards and no paths; `npm test` checks the config and that `app/app.json` whitelists exactly `backendOrigin`.
- The server refuses to start with a real `TELEGRAM_BOT_TOKEN` unless `PUBLIC_URL` is that HTTPS origin (Telegram's webhook needs HTTPS too). TLS is terminated in front of the Node server (any reverse proxy).
- In the store build the phone page shows the server address read-only: it can only be the whitelisted one.
- The origin is an `sslip.io` name (it resolves to the server's IP, so Let's Encrypt can issue a certificate without a domain of our own). Moving to a shop's own domain = change `backendOrigin`, `npm run manifest`, point the domain at the server, set `PUBLIC_URL`, register the webhook again.

### Live server (real Telegram bot)

The demo video (https://youtu.be/ckpQBYfiy6w) was recorded against a local server with a fake Telegram, not against this live server.

What runs now (25 Nov 2026):

| Part | Value |
|---|---|
| Host | One Vultr VM (2 vCPU Skylake, 4 GB, Ubuntu 24.04), shared with another demo of ours |
| TLS | Caddy in front, Let's Encrypt certificate for `tellthemall.149-248-46-73.sslip.io`, proxy to Node on `127.0.0.1:8787` |
| Server | Node 24.22.3 (official tarball, sha256 checked), `node server/main.ts` as a systemd service under its own user, data in one SQLite file |
| Env | `TELEGRAM_BOT_TOKEN`, `WEBHOOK_SECRET`, `APP_KEY`, `PUBLIC_URL`, `BOT_USERNAME=TellThemAllDemoBot` in a root-only env file; the demo shop's `fixtures/catalogue.demo.json` and `fixtures/shop.demo.json` as her lists |
| Voice | whisper.cpp v1.9.5 built on the VM (commit `d1be6fde`), model `ggml-small-q5_1.bin` (sha256 above), `STT_LANGUAGE=en` |
| Webhook | `setWebhook` to `/telegram/webhook` with `secret_token`, `allowed_updates` = `message`, `business_connection`, `business_message`, `edited_business_message` |

Checked by us on 25 Nov 2026 (our own log; nobody outside the team has verified these):
- `GET /api/health` -> `{"ok":true}`; `/api/inbox` without the pairing key -> 401; a webhook POST without the secret -> 401.
- `getWebhookInfo`: our URL, no `last_error_message`, 0 pending updates.
- A webhook update with the secret and `/start` from a chat that does not exist: the server answered it through the real Bot API, and Telegram said `400 chat not found` (that chat id was made up on purpose, so nobody got a message). That checks the token, the outbound call and the error path.
- Speech-to-text on the VM: the "batch shipped" WAV came back as `batch shipped.` through `POST /api/voice` (the glasses route) in 12.0 s with `en` and 21 s with `auto`. The VM's CPU is the cost here: the same model takes 0.9-1.8 s on an M4 (see "Measured").
- `npm run sim-live`: the glasses app in the simulator paired with the live server and showed `No Telegram shop connected yet` (true at that moment: no Business account had connected the bot).

Run the glasses side against it:

```bash
TTA_KEY=<the server's APP_KEY> npm run sim-live      # simulator window -> local relay -> live server
curl -X POST 127.0.0.1:8788/ctl/input -d '{"action":"click"}'                 # tap (up, down, double_click, ...)
curl -X POST 127.0.0.1:8788/ctl/say -d '{"wav":"fixtures/voice/batch_shipped.wav"}'   # the "microphone"
curl '127.0.0.1:8788/ctl/shot?out=docs/probes/tmp/live.png'                  # what the glasses show
```

The relay adds the pairing key, which on a phone the seller types into the phone page once; the simulator has no phone page to type into and no microphone, so `/ctl/say` feeds a WAV into the voice session the app opened, through the same route the G2 microphone uses.

## Measured (simulator, fake Telegram)

`npm run sim-batch` on an Apple M4 Mac mini, 25 Nov 2026. Two runs: a re-run on a clean clone of commit cf64569 during our second review round (the flow that still had the "Send to 8?" screen), and our own run after that screen was removed (`docs/probes/day3-measured.json`).

| Step | Re-run at cf64569 | This flow |
|---|---|---|
| Speech-to-text, "batch shipped." (0.7 s of audio), whisper.cpp small q5_1, CPU, language `auto` | 1.66-1.69 s | 1.74-1.81 s |
| Release of the touchpad -> fan-out card on the glasses | 1.68-1.83 s | 1.83-1.98 s |
| Send tap -> all 8 sent | 5.05 s | 5.05 s (5.00 s cancel window + 0.008 s for 8 sends) |
| Phrase end -> all 8 sent, with no time spent looking at the card | 6.9 s | 7.0 s |

Not in these numbers: the swipes through all 9 messages and the swipe down to `Send to 8` (about 11 more inputs; how long a person takes to read 9 messages was not timed). Conditions: fake Bot API, the voice is a macOS `say` WAV fed to the server route, simulator, M4. The other fixture phrases take 0.9-1.2 s each in whisper with `en` (`npm test`, `test/stt.test.ts`). The send time is the fake Bot API, which answers at once. Real Telegram adds one HTTPS round trip per customer, because the sends are sequential. The phone baseline (washing hands and writing 9 chats) is not measured yet.

![fan-out card](docs/probes/day3-02-card.png) ![result](docs/probes/day3-08-result-after-restart.png)

## How this was built

- **Before 23 Nov 2026 (no code).** Research and plans only, kept outside this repository: a reading of the contest rules and the Even Hub docs (18 Nov), SDK notes (18-19 Nov), a trend brief and a demand-research note (18-19 Nov), the idea write-up and four rounds of idea reviews (18-19 Nov), user notes ("who is the seller, what hurts", 19 Nov), a build plan (19 Nov), and one screenshot from simulator 0.9.5 that checked Cyrillic renders (18 Nov). None of these files is code, and none of them is in this repository.
- **From 23 Nov 2026.** All code, tests, fixtures, scripts and screenshots in this repository were written from 23 Nov 2026 on. The record is the commit history of our working repository: `git log --format='%h %ad %s' --date=iso`.
- The first twelve commits (68c2205 to b206f09) landed between 14:21 and 15:21 UTC on 23 Nov. Several of their messages say "Day 2", "Day 3" or "day4": those were stages of the build plan, not calendar days. Later commits use plain subjects. The working history is not rewritten.
- **The public repository keeps the dated build history.** It was rewritten once, before the first push, to drop 16 stills of the live run (`devlog/live` 03-06, 08-12, 17-23) that show the Telegram names and chat ids of our own test accounts, and to replace those names in text; `devlog/live/REMOVED.md` says what the stills showed. Commit dates are kept, so hashes differ from our working copy.
- Open-source dependencies are listed under "Dependencies".

## Data and privacy

- The server stores every message of every chat the seller connects, both directions, with the customer's first name, username, Telegram chat id, orders and opt-outs. There is no retention limit or automatic deletion yet. Data stays in one SQLite file on the shop's own server.
- The order confirmation tells the customer, in their language, that the chat is saved on the shop's server to handle the order, and that `STOP` stops updates.
- Nothing is sent to a customer without a Send tap from the paired glasses app, after the app drew the full text, and after a 5 s window to cancel. The server checks the text the app says it showed; it cannot know that a person read it, and any client that holds the pairing key can tap (that is how scripted taps sent a message after STOP on 25 Nov). One exception to the tap: the shop bot answers a customer's own `/start` or `START` with one line. The seller can disconnect the bot at any time in Telegram.
- After `STOP`, `/start` does not turn updates back on; only the word `START` does. The link in an order confirmation carries a random token, not the customer's Telegram chat id.
- A customer's voice note, photo or file is never downloaded: the glasses only say that one came.
- The glasses app talks to one origin only, the shop's server (`backendOrigin` in `tta.config.json`, the `app.json` whitelist, CORS on the server). It contains no API keys.
- Microphone: used only while the wearer talks: holding the touchpad, or between two taps (on the list, to say an update; on Edit, to say a reply). The audio goes to the shop's own server and is turned into text there by whisper.cpp. It exists as a temporary file only while that runs and is then deleted; it is not kept.
- Secrets come from environment variables. They are never logged and never committed.

## Limits (honest)

- Built and tested in the simulator only. We have no G2 hardware, and the simulator does not reproduce BLE timing or the locked-phone lifecycle.
- Simulator 0.9.5 does not draw the system exit dialog. It receives `shutDownPageContainer` and clears the display (see `docs/probes/PROBES.md`).
- One live run through a real Telegram Business connection so far (25 Nov 2026, `devlog/LIVE_RUN_2026-11-25.md`): one seller account (our team, free Telegram, no Premium) and two customer accounts that are also our team, not strangers. The glasses side was the Even Hub simulator, not a G2, and the voice was a recorded macOS `say` file. After that run one message reached a customer who had said STOP, sent by scripted taps of our own checks (see the top of this page). Every number in "Measured" and in the day run is still from `FakeBotApi`.
- Every voice in every run is a synthesized file (macOS `say`). No person has spoken to it yet, in any language.
- The live server is one small shared VM on a demo origin (`sslip.io`), not a shop's own server. Speech-to-text there takes about 12 s per short phrase (2 vCPU, no GPU). It keeps running only as long as that VM does.
- The store build's WebView origin is not known to us yet, so `ALLOWED_ORIGINS` on the live server lists only the local dev and simulator origins.
- The microphone path is checked up to the server, not from a real G2. The simulator on this Mac has no input device, so `sim-batch` plays the microphone: it posts the fixture WAV (made with macOS `say`) as 100 ms PCM chunks to the same route the app uses. A real voice in a noisy studio will be harder than `say`.
- Facts are fixed rules in English, with some Ukrainian and Russian. Anything else is refused, not guessed. Speech-to-text detects the language (`auto`), which is slower than a fixed language and may guess wrong on a very short phrase; only English `say` WAVs were run.
- Speech-to-text is CPU-only in our build (no Metal), about 1.7-1.8 s per short phrase on an M4 with `auto` (0.9-1.2 s with a fixed language).
- The Ukrainian vocative covers only the sure forms (-а, -я, -ія); other names are left out of the greeting.
- Order detection uses rules: it reads one item per message, no quantities, and only the catalogue's aliases. Every match is a proposal that the seller confirms.
- Prices go out exactly as the seller wrote them. Shipping times are translated only when they are plain numbers of days; anything else needs her own `daysUk` / `daysRu`, or the card asks her.
- Tracking numbers are matched by first name or @username only; a courier list with surnames only is not matched (it is said back).
- Daily questions use rules too. A word form that is not in the catalogue's list ("зелені вази") or a question without the usual words ("how much longer?") becomes a card for the seller, not a draft. Matching was measured on our own hand-labelled messages, not on a real shop's chats.
- Emoji are removed from the glasses text because the firmware font has none. The messages that go out are unchanged.
- A message with two questions in it ("how much is the blue mug? and can you put a name on it?") gets a draft for the one the rules recognise; the card shows the customer's message on one line, so the second question can be cut off. She can see it on her phone, not on the card. Not fixed yet.
- An update that already went out cannot be corrected or edited from the glasses; a correction is refused, and she fixes it from her phone.
- Tracking numbers cannot be added from the glasses, only on the phone page or through the shop bot.
- An update understands shipped, delay, sold out, back in stock, pickup closed, with names and catalogue items. "I'm ill, nothing ships this week" or "tell everyone in Germany" is refused, not guessed.
- No real shop has used it yet, and we have no named seller: the live run used our own accounts.

## Dependencies

Pinned exact versions, installed with `--ignore-scripts`:
`@evenrealities/even_hub_sdk` 0.0.16, `@evenrealities/evenhub-simulator` 0.9.5 (dev), `vite` 6.4.6 (dev), `typescript` 5.9.3 (dev), `@types/node` (dev).
Speech-to-text, not in npm and not committed: whisper.cpp v1.9.5 (MIT, built from source with `scripts/build-whisper.sh`), model `ggml-small-q5_1.bin` from the official `ggerganov/whisper.cpp` Hugging Face repo at revision `5359861c`, sha256 above (MIT, OpenAI Whisper weights).
`esbuild` (pulled in by Vite) declares a `postinstall` script. It is not needed: the platform binary comes as an optional dependency and works without it.
The server has no runtime dependencies. It uses `node:http` and `node:sqlite`.

## License

MIT © 2026 Elite Product LLC
