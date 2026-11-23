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
-- Customers who replied STOP: no automated updates, on any channel.
CREATE TABLE IF NOT EXISTS optouts (
  chat_id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL
);
`

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  return db
}
