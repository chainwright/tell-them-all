import type { SendMessageParams, SentMessage } from './types.ts'

/** Everything the server needs from Telegram. Swap the implementation, keep the logic. */
export interface BotApi {
  sendMessage(params: SendMessageParams): Promise<SentMessage>
}

export class TelegramApiError extends Error {
  readonly code: number
  readonly retryAfter?: number
  constructor(code: number, description: string, retryAfter?: number) {
    super(`Telegram API ${code}: ${description}`)
    this.code = code
    this.retryAfter = retryAfter
  }
}

/**
 * In-memory Bot API used by tests and `npm run demo`. It never touches the network.
 * `failNext` lets a test queue errors (for example a 429 with retry_after).
 */
export class FakeBotApi implements BotApi {
  readonly sent: Array<SendMessageParams & SentMessage> = []
  /** Every call, including the ones that failed. */
  calls = 0
  private nextId = 1000
  private failures: Error[] = []

  /** A TelegramApiError is a definite answer from Telegram; any other Error plays a timeout or a dropped connection. */
  failNext(error: Error): void {
    this.failures.push(error)
  }

  async sendMessage(params: SendMessageParams): Promise<SentMessage> {
    this.calls++
    const failure = this.failures.shift()
    if (failure) throw failure
    const msg: SentMessage = { message_id: this.nextId++, chat_id: params.chat_id, date: Math.floor(Date.now() / 1000) }
    this.sent.push({ ...params, ...msg })
    return msg
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  json(): Promise<unknown>
}>

interface TgResponse<T> {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number }
}

/**
 * Real Bot API over HTTPS. Only built when TELEGRAM_BOT_TOKEN is set.
 * The token is kept in a private field and never appears in errors or logs.
 */
export class HttpBotApi implements BotApi {
  readonly #token: string
  readonly #fetch: FetchLike
  readonly #maxRetries: number
  readonly #sleep: (ms: number) => Promise<void>

  constructor(
    token: string,
    opts: { fetch?: FetchLike; maxRetries?: number; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    if (!token) throw new Error('HttpBotApi needs a bot token')
    this.#token = token
    this.#fetch = opts.fetch ?? (globalThis.fetch as unknown as FetchLike)
    this.#maxRetries = opts.maxRetries ?? 3
    this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  async sendMessage(params: SendMessageParams): Promise<SentMessage> {
    const r = await this.#call<{ message_id: number; date: number; chat: { id: number } }>('sendMessage', params)
    return { message_id: r.message_id, chat_id: r.chat.id, date: r.date }
  }

  async #call<T>(method: string, body: object): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(`https://api.telegram.org/bot${this.#token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        // No answer in 15 s: the caller treats it as "may or may not have gone out", never as a failure to retry.
        signal: AbortSignal.timeout(15000),
      })
      const data = (await res.json()) as TgResponse<T>
      if (data.ok && data.result !== undefined) return data.result
      const code = data.error_code ?? 0
      const retryAfter = data.parameters?.retry_after
      if (code === 429 && attempt < this.#maxRetries) {
        // Telegram refused it outright (nothing was sent), so trying the same message again is safe.
        await this.#sleep(((retryAfter ?? 1) + 0.25) * 1000)
        continue
      }
      throw new TelegramApiError(code, data.description ?? 'unknown error', retryAfter)
    }
  }
}
