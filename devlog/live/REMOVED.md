# Live run stills that are not in the public copy

`devlog/live/NN.png` are simulator frames (576 x 288) of the glasses app during the live run of 25 Nov 2026 (`../LIVE_RUN_2026-11-25.md`). Fifteen of the 23 (03-06, 09-12, 17-23) show the Telegram name, the first name or the numeric chat id of our two test customer accounts, so `tools/public_export.sh` leaves them out of the public copy. Still 08, a blank frame from the middle of that run, is left out with them: 16 in all.

This is what they showed, word for word, transcribed during our second review round. The Telegram name of customer A is replaced by `@customerA`, the first name of customer B by `CustomerB`, and chat ids by `<id>`; nothing else is changed. Six rows (04, 05, 17, 19, 20, 23) were checked against the stills again on 25 Nov. `[>]` marks the highlighted list row.

The frames are from the code as it was that day: the fan-out card still began with `Heard:`, tracking read `Tracking for 0 of 2`, Send was the first row with a `Send to 1?` question after it, the order link carried the chat id, and the confirmation still said "I keep our messages only for your order" (not true, corrected in a7f8b66).

| Still | On screen |
|---|---|
| 01 | in the repository: `01.png` |
| 02 | in the repository: `02.png` |
| 03 | `1 customer waiting · tap one to answer` / `Shipped a batch? Last row (or hold): "batch shipped"` / list: `[>] Not sent yet · Shipped today: 0 paid orders` · `New order · @customerA: blue mug, says paid` · `Back to the first` · `Say an update to everyone` |
| 04 | `@customerA: "I'll take the blue mug, paid"` / `Add to orders: blue mug` / `@customerA says: paid - check your bank` / `You send from your Telegram: "Thanks, @customerA! Your order is noted: blue mug. Updates on it: t.me/TellThemAllDemoBot?start=c<id> I keep our messages only for your order; reply STOP to get no` / `1/2 · tap or swipe = more · double tap = back` |
| 05 | `@customerA · 2/2` / `updates."` / list: `[>] Add order, paid · tell @customerA` · `Add, not paid yet · tell @customerA` · `Later` |
| 06 | `Add the order as paid and tell @customerA?` / `You can still cancel for 5 s after this.` / `tap = yes · double tap = no` |
| 07 | in the repository: `07.png` |
| 08 | blank (black) frame |
| 09 | `1 customer waiting · tap one to answer` / `Shipped a batch? Last row (or hold): "batch shipped"` / list: `[>] Not sent yet · Shipped today: 0 paid orders` · `New order · CustomerB: green vase, says paid` · `Say an update to everyone` |
| 10 | `1 customer waiting · tap one to answer` / `Shipped a batch? Last row (or hold): "batch shipped"` / list: `[>] New order · CustomerB: green vase, says paid` · `Say an update to everyone` |
| 11 | `CustomerB: "Добрий день! Візьму зелену вазу, вже оплати…` / `Add to orders: green vase` / `CustomerB says: paid - check your bank` / `You send from your Telegram: "Дякую! Ваше замовлення записано: зелена ваза. Новини про нього: t.me/TellThemAllDemoBot?start=c<id> Листування зберігаю лише для замовлення; напишіть STOP, щоб не` / `1/2 · tap or swipe = more · double tap = back` |
| 12 | `Sending to CustomerB in 5s` / `"Дякую! Ваше замовлення записано: зелена ваза. Нови…` / `double tap = cancel` |
| 13 | in the repository: `13.png` |
| 14 | in the repository: `14.png` |
| 15 | in the repository: `15.png` |
| 16 | in the repository: `16.png` |
| 17 | `Heard: "batch shipped."` / `Shipped today: 2 paid orders` / `To: @customerA` / `Not sent: CustomerB - you tell from your phone` / `Tracking for 0 of 2 · none yet: @customerA, CustomerB` / list: `[>] See all 2 messages` · `Later` |
| 18 | `1/2 · @customerA · from your Telegram` / `"Hi @customerA, your blue mug shipped today!"` / `tap = leave @customerA out` / `swipe = next · double tap = back` |
| 19 | `2/2 · CustomerB · not from the glasses` / `"Добрий день! Ваше замовлення (зелена ваза) сьогодні відправлено."` / `Not sent: said STOP.` / `tap = remind me to tell them` / `swipe = summary · double tap = back` |
| 20 | `You saw all 2 messages.` / `Goes to 1: @customerA` / `Not sent: CustomerB - tell from your phone` / list: `[>] Send to 1` · `Later` |
| 21 | `Send to 1?` / `@customerA` / `tap = yes, send · double tap = no` |
| 22 | same as 21 |
| 23 | `1 messaged - orders updated` / `Not sent: CustomerB - said STOP` / `CustomerB is in your list to tell from your phone.` / `tap = continue` |

In the stills, customer A's name was the account's Telegram @username: that account has a handle where a first name would be, and the app greeted by it ("Hi @customerA, …"), which reads like a robot. Customer B's was a Latin first name.
