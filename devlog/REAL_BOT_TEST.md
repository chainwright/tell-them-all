# Real bot test: one seller, two customers

Server: `https://tellthemall.149-248-46-73.sslip.io` · bot: @TellThemAllDemoBot · written 25 Nov 2026, before the run.

This is the plan as it was then, corrected where it was wrong. The flow has changed since: there is no `yes` tap after Send any more, the order link carries a random token, and the fan-out card starts with `Nothing sent yet`. What happened in the run is in `LIVE_RUN_2026-11-25.md`.

Three Telegram accounts:
- **S, the seller.** The owner's own account. The shop runs from here.
- **A, customer 1.** Any other account (a second phone, a friend). Writes in English.
- **B, customer 2.** A third account. Writes in Ukrainian.

The glasses side runs in the Even Hub simulator on the Mac mini (`TTA_KEY=… npm run sim-live`). The operator drives it and saves a screenshot after each step. The owner only does the Telegram steps.

Each step below gives what to send and what should come back. In the texts, `<A>` and `<B>` are the first names on those accounts. The texts were checked on 25 Nov 2026 with the same server code against the fake Bot API.

## 0. Before the test (seller, about 2 minutes)

1. In @BotFather: `/mybots` > @TellThemAllDemoBot > Bot Settings > **Business Mode** > Turn on.
   Check (operator): `getMe` says `can_connect_to_business: true`. On 25 Nov it said `false`.
2. On S: Telegram > Settings > **Telegram Business** > **Chatbots** > type `@TellThemAllDemoBot` > Add. Allow it to **reply to messages**. Under chats, pick **only the shop's customer chats** (here: just A and B). Never "all 1-to-1 chats": the server stores every message of every chat the bot is connected to, so that choice would store the seller's private chats with friends and family too.
   - Should happen: the server gets a `business_connection` update, and the simulator goes from `No Telegram shop connected yet` to the list (`Nothing waiting`).
   - If Telegram asks for Premium here, stop and say so. The README says Bot API 10.0 dropped that requirement, but we have not seen it on a real account yet.

## 1. The shop bot alone (A)

A opens @TellThemAllDemoBot and taps **Start**.
- A should get: `You'll get news about your order here. Reply STOP to get none.`
- Nothing shows on the glasses, because this message needs no decision.

## 2. A question answered from her list (A writes to S, not to the bot)

A sends to S: `Hi! Is the blue mug still available?`
- Glasses: one card, `Your list: blue mug - 2 left`. The draft goes from S's own account. The operator taps Send, then `yes`, and the 5 s countdown runs.
- A should get from **S**: `Hi <A>, yes, the blue mug is in stock - 2 left. Shall I keep one for you?`

## 3. An order that says "paid" (A)

A sends to S: `I'll take the blue mug, paid`
- Glasses: add-order card, `Add to orders: blue mug`, `<A> says: paid - check your bank`. The operator picks `Add order, paid · tell <A>`.
- A should get from S: `Thanks, <A>! Your order is noted: blue mug. Updates on it: t.me/TellThemAllDemoBot?start=<token> Our chat is saved on the shop's server to handle your order; reply STOP to get no updates.`
- A taps that link and then Start. A should get the same line as in step 1.

## 4. An order in Ukrainian (B)

B sends to S: `Добрий день! Візьму зелену вазу, вже оплатила`
- Glasses: add-order card for `зелена ваза`. The operator picks `Add order, paid`.
- B should get from S, in Ukrainian: `Дякую, <B in the vocative, or no name>! Ваше замовлення записано: зелена ваза. Новини про нього: t.me/TellThemAllDemoBot?start=<token> Листування зберігаю лише для замовлення; напишіть STOP, щоб не отримувати новин.`
- Write it exactly like this. In the dry run, `Беру зелену вазу, оплатила` was read as Russian, so B got the Russian text (see "Found while preparing").

## 5. One phrase, both customers ("batch shipped")

Glasses: the operator taps `Say an update to everyone`, feeds `fixtures/voice/batch_shipped.wav` as the microphone, and taps again. Speech-to-text takes about 12 s on this server.
- Card: `Heard: "batch shipped."`, `Shipped today: 2 paid orders`, `To: <A>, <B>`. The operator swipes through both messages, then Send to 2, then the 5 s countdown.
- A should get from S: `Hi <A>, your blue mug shipped today!`
- B should get from S: `Добрий день, <B>! Ваше замовлення (зелена ваза) сьогодні відправлено.` If B's name has no sure vocative form, the greeting leaves the name out.

## 6. STOP (B)

B sends to S: `STOP`
- No card on the glasses.
- A second "batch shipped" now leaves B out. This one is optional.

## 7. Ask again (A, optional)

A sends to S: `any news?`
- Glasses: `<A> asks again`, `You told <A> … "Hi <A>, your blue mug shipped today!"`, `Resend to <A>`.

## What gets written down after the test

- For each step, what arrived on A's and B's phones (a screenshot from each phone is best), the time, and the glasses screenshot.
- Any difference from the texts above, word for word.
- After that, README "Limits" changes from "no customer message has gone through a real Business connection" to what actually ran.

## Found while preparing (25 Nov 2026)

- `getMe` for @TellThemAllDemoBot: `can_connect_to_business: false`. Business Mode is off until step 0.1.
- Language: `Беру зелену вазу, оплатила` is detected as Russian, because the words are spelled the same in both languages and `оплатила` is not in the Ukrainian word list (`server/lang.ts`, `UK_WORDS` has only `оплатив`). That customer would get the Russian confirmation. Fixed in e377d01 (25 Nov 2026): the feminine and plural payment words count as Ukrainian, and the test failed first.
- The fan-out goes through `chat` (S's own account) only if the customer wrote to S in the last 24 h. In this test they all do. A customer who only started the bot gets the message from the bot instead.
