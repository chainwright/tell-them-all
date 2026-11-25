# Simulator probes (23 Nov 2026; run again on 25 Nov 2026 after the action rows changed)

Simulator 0.9.5, SDK 0.0.16, macOS (arm64). Run with `npm run probes`. Raw observations are in `probes.json`, and the screenshots come from `GET /api/screenshot/glasses`.
This page records only what the simulator showed. Hardware may differ, and nothing here has been checked on a G2.

| Probe | What we saw | Screenshot |
|---|---|---|
| Cyrillic card | Ukrainian renders in full in the list row and on the card: "Олена: Добрий день! Синя чашка ще є?", "Привіт, Олена! Дякую…", including є, і. | `probe-01-inbox-cyrillic-row.png`, `probe-02-cyrillic-card.png` |
| List item limit | A list item over **63 UTF-8 bytes** is rejected and the whole `rebuildPageContainer` returns `false`. Simulator log: "list item text length 80 exceeds limit of 63 bytes". The docs say "64 characters", but Cyrillic takes 2 bytes a letter, so about 31 letters fit. The app now cuts labels by bytes. | none |
| List selection | The firmware moves the highlight itself, so `down` sends no event to the app. A tap on row 2 arrives as `listEvent` with `currentSelectItemIndex: 1`. A tap on row 1 arrives without the index, sometimes as `listEvent` with no index and once as a bare `sysEvent`. The app treats a missing index as row 0 for opening a card, but never as Send: wherever a row sends, row 0 is `Later` and Send is row 1 (`check-02-card.png`). | none |
| Long press | `long_press` / `long_press_release` arrive as `sysEvent` eventType 9 and 10, also while a list holds event capture. | `probe-03-edit-listening.png` |
| Mic PCM | **Not verified.** This Mac has no audio input device. `--list-audio-input-devices` reports "No input devices available", the simulator logs "AudioControl error … coreaudio", and `audioControl(true)` returns `false`. No `audioEvent` arrived. The app now says "Microphone not available" and does not show a fake "Listening…". This needs a machine with a microphone, or the hardware. | `probe-04-edit-heard.png` |
| textColor | Five distinct levels. Each row renders at a single alpha value: 0 → 131, 1 → 179, 2 → 197, 3 → 230, 4 → 255. Level 0 is visible in the simulator. The docs warn it may be near-invisible on hardware. | `probe-08-textcolor-levels.png` |
| Contextual menu | `context_menu` raises an overlay on the left with only our two items (`Check for new messages`, `Privacy`). The simulator draws no system slots. It sends `FOREGROUND_ENTER` (4), then `down` + `click` sends `menuItemClickEvent {itemID: 2}`, then `FOREGROUND_EXIT` (5). | `probe-05-context-menu.png`, `probe-06-after-menu-pick.png` |
| Restart keeps state | We opened a card, killed the simulator and started it again without `?reset=1`. The first frame came back on the same card ("ready screen=card"), from `localStorage`. | `probe-07-after-restart.png` |
| Root double tap | The app calls `shutDownPageContainer(1)`, and the simulator logs `ShutDownPageContainer`. Simulator 0.9.5 **does not draw the system exit dialog**: the framebuffer goes blank (lit pixels 3454 → 0). `sim-check` therefore asserts the call, not the dialog. | `check-04-after-root-double-tap.png` |

| Swipe on a text page | On a text container that holds event capture and has nothing to scroll, `up` / `down` reach the app as scroll boundary events (`SCROLL_TOP_EVENT` / `SCROLL_BOTTOM_EVENT`). The preview uses this: 8 downs moved through all 9 messages (`sim-batch`). On a list, the firmware moves the highlight and the app gets nothing (see above). | `day3-05-preview-1.png`, `day3-06-preview-9-lena.png` |
| Restart in the middle of a send | We tapped Send and killed the simulator 2.5 s into the 5 s window. The server sent all 8 anyway. After the restart the app came back on the same screen and showed the result. | `day3-07-countdown.png`, `day3-08-result-after-restart.png` |
| Stacked text blocks | A card is drawn as up to 4 text containers (each sized to its lines, own `textColor`) above our list: quote at 2, list row at 3, the outgoing text at 4. A block taller than its text shows a scroll bar, so each is sized exactly; the font fits about 68 Latin / 54 Cyrillic letters per 576 px line, so text is wrapped at 52. | `day4-06-answer-shipping.png`, `check-02-card.png` |

| Menu from a card page | On a card (text + our action list), `context_menu`, then `down` + `click`, opens Privacy from the OS menu. Double tap returns to the same card (`sim-day`). | `day4-04-privacy-from-card.png` |
| Long lists | Round 1: with 7 cards under the header line, the list showed 5 full rows and cut the 6th at the bottom edge. Now the app draws at most 5 rows (a `More: N more waiting` row pages on, the last row starts an update) and puts the list right under the 2-line header: no half row, no empty band. | `day4-17-afternoon-list.png` |

Other notes:
- Mic: still no input device, so `sim-batch` opens the app with `?mic=feed`. The app opens the voice session as usual and ignores the failed `audioControl(true)`, and the script posts the PCM for it. The server path is the one the glasses use. The part from the G2 mic to `audioEvent` is not tested.
- Emoji: a customer's "paid ✅" drew ✅ as an empty box (not dropped, as the docs say for unknown glyphs). The app now strips emoji from glasses text (`day2-02-add-order-card.png` is after the fix).
- The first frame is our own "Connecting to your shop server…" page, then the list once the server answers. In these simulator runs we saw no black first frame. One still from our live run of 25 Nov 2026 (still 08) is a blank frame; we do not know the cause, so "never black" is not something we can claim.
- Line height is about 27 px and the font is proportional. The card text, the draft and our 3-item action list fit on one screen.
