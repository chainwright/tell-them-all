// The small subset of Telegram Bot API objects this server reads.
// Field names follow https://core.telegram.org/bots/api exactly.

export interface TgUser {
  id: number
  is_bot?: boolean
  first_name: string
  last_name?: string
  username?: string
}

export interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  first_name?: string
  last_name?: string
  username?: string
}

export interface TgMessage {
  message_id: number
  date: number
  chat: TgChat
  from?: TgUser
  text?: string
  caption?: string
  business_connection_id?: string
  // Messages with no text. We only read that they are there (never the file): the seller is told to look on her phone.
  voice?: object
  video_note?: object
  photo?: object[]
  sticker?: object
  video?: object
  animation?: object
  audio?: object
  document?: object
  location?: object
  contact?: object
}

export interface TgBusinessBotRights {
  can_reply?: boolean
  [key: string]: boolean | undefined
}

export interface TgBusinessConnection {
  id: string
  user: TgUser
  user_chat_id: number
  date: number
  /** Bot API 9.0+: rights object. Older payloads carried a top-level can_reply. */
  rights?: TgBusinessBotRights
  can_reply?: boolean
  is_enabled: boolean
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  business_connection?: TgBusinessConnection
  business_message?: TgMessage
  edited_business_message?: TgMessage
}

export interface SendMessageParams {
  chat_id: number
  text: string
  business_connection_id?: string
}

export interface SentMessage {
  message_id: number
  chat_id: number
  date: number
}
