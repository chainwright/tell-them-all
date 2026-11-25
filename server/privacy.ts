// The shop bot's privacy policy (BotFather > Privacy Policy points here: /privacy).
// Plain words; the same facts as README "Data and privacy".
export const PRIVACY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tell-them-all shop bot: privacy</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 16px;color:#111;background:#fff}h1{font-size:1.4rem}</style></head><body>
<h1>Tell-them-all shop bot: privacy</h1>
<p>This bot helps one small shop answer its customers on Telegram. It is a demo for the Even Realities hackathon, run by Elite Product LLC.</p>
<h2>What it keeps</h2>
<p>Every message in a chat between you and the shop, in both directions, with its date; your first name, username and Telegram chat id; your orders; and whether you sent STOP. It is kept in one database on the shop's server, with no automatic deletion yet. It is not sold or shared.</p>
<h2>What it sends</h2>
<p>Nothing goes to you unless Send was tapped in the shop's glasses app, after the app showed the full text. The one exception: if you send /start to the bot, it answers with one line about updates and STOP. After STOP, /start does not turn updates back on: send the word START for that.</p>
<h2>Voice</h2>
<p>The seller's voice is turned into text on the shop's server. The audio sits in a temporary file only while that runs and is then deleted. Customers' voice messages are not processed.</p>
<h2>Stop</h2>
<p>Send <b>STOP</b> to stop all updates from the shop. After STOP the shop's glasses can only answer a question you send afterwards; nothing else goes out to you. To have your data deleted, write to the shop: it is removed by hand, there is no automatic way yet.</p>
</body></html>`
