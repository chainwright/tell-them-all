import { checkOrigin } from '../shared/origin.ts'

/**
 * With a real bot token the server must know the HTTPS origin it is reached at (the one in
 * tta.config.json and the app's whitelist; Telegram's webhook needs HTTPS too). null = fine.
 */
export function checkPublicUrl(url: string | undefined, realTelegram: boolean): string | null {
  if (!realTelegram) return null
  if (!url) return 'PUBLIC_URL (the server\'s https origin, e.g. https://shop.example.com) is required when TELEGRAM_BOT_TOKEN is set.'
  const bad = checkOrigin(url)
  return bad ? `PUBLIC_URL: ${bad}` : null
}
