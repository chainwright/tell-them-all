import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export type Db = DatabaseSync

const SCHEMA = `
CREATE TABLE IF NOT EXISTS business_connections (
  id TEXT PRIMARY KEY,
  owner_user_id INTEGER NOT NULL,
  owner_chat_id INTEGER NOT NULL,
  can_reply INTEGER NOT NULL,
  is_enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- One row per customer. chat_id is the customer's private chat id, which is
-- the same id for the seller's Business chat and for the shop bot chat.
CREATE TABLE IF NOT EXISTS chats (
  chat_id INTEGER PRIMARY KEY,
  business_connection_id TEXT,
  first_name TEXT NOT NULL,
  username TEXT,
  last_in_at INTEGER,
  last_out_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  tg_message_id INTEGER,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  via TEXT NOT NULL CHECK (via IN ('business', 'bot')),
  text TEXT NOT NULL,
  date INTEGER NOT NULL,
  UNIQUE (chat_id, via, tg_message_id)
);
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  quote TEXT NOT NULL,
  draft TEXT NOT NULL,
  item TEXT,
  paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS actions (
  client_action_id TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  item TEXT NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  tracking TEXT,
  source_message_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Customers who opened the shop bot through the deep link in their order confirmation.
CREATE TABLE IF NOT EXISTS bot_subscribers (
  chat_id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  start_payload TEXT
);
-- The "get updates" link in an order confirmation: t.me/<bot>?start=<token>. The token is random,
-- one per customer, so the link shows nothing about the customer (no Telegram chat id).
CREATE TABLE IF NOT EXISTS order_links (
  token TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
-- One-to-many updates ("batch shipped"). Times in milliseconds.
CREATE TABLE IF NOT EXISTS fanouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  heard TEXT NOT NULL,
  fact TEXT NOT NULL,
  headline TEXT NOT NULL,
  arithmetic TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  send_at INTEGER,
  accepted_at INTEGER,
  finished_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fanout_recipients (
  fanout_id INTEGER NOT NULL,
  pos INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  note TEXT NOT NULL,
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  skip INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error TEXT,
  tg_message_id INTEGER,
  sent_at INTEGER,
  PRIMARY KEY (fanout_id, chat_id)
);
CREATE TABLE IF NOT EXISTS fanout_actions (
  client_action_id TEXT PRIMARY KEY,
  fanout_id INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- What the seller said is in stock. count NULL = in stock, count not given.
-- Seeded from the catalogue; "sold out" / "back, 4 left" updates change it once sent.
CREATE TABLE IF NOT EXISTS stock (
  item TEXT PRIMARY KEY,
  available INTEGER NOT NULL,
  count INTEGER,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- One row per approved one-to-one message (card + exact text). Claimed before the call to
-- Telegram, so the same approved message never goes out twice, even after a timeout.
CREATE TABLE IF NOT EXISTS sends (
  key TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'unknown')),
  tg_message_id INTEGER,
  at INTEGER NOT NULL
);
-- The seller's choice of language for one customer (otherwise taken from their messages).
CREATE TABLE IF NOT EXISTS customer_lang (
  chat_id INTEGER PRIMARY KEY,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'uk', 'ru'))
);
-- Shop settings the seller changes from the phone page (speech-to-text language).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Customers who replied STOP: no automated updates, on any channel.
CREATE TABLE IF NOT EXISTS optouts (
  chat_id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL
);
`

// Columns added after the first release; added in place to an existing file.
const CARD_COLUMNS: Array<[string, string]> = [
  ['topic', 'TEXT'],
  ['fact_line', 'TEXT'],
  ['missing', 'TEXT'],
  ['told_text', 'TEXT'],
  ['told_at', 'INTEGER'],
  // Send / add-order accepted and waiting out the cancel window (ms), and what exactly goes out.
  ['send_at', 'INTEGER'],
  ['send_text', 'TEXT'],
  ['send_action', 'TEXT'],
  ['send_paid', 'INTEGER'],
  ['prev_status', 'TEXT'],
  ['result', 'TEXT'],
]

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  const have = new Set((db.prepare(`PRAGMA table_info(cards)`).all() as Array<{ name: string }>).map((c) => c.name))
  for (const [name, type] of CARD_COLUMNS) if (!have.has(name)) db.exec(`ALTER TABLE cards ADD COLUMN ${name} ${type}`)
  return db
}
