/**
 * Sends a staff alert to a Telegram chat through a bot (free, instant on a phone).
 * Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID; without them alerts stay in the admin panel.
 * Never throws: alert delivery must not break the job that raised the alert.
 */
export async function sendTelegram(
  config: { token?: string; chatId?: string },
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!config.token || !config.chatId) return false;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.chatId,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const ICON = { info: 'ℹ️', warning: '🟠', critical: '🔴' } as const;

export function formatAlert(a: {
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body?: string;
}): string {
  return `${ICON[a.severity]} Calling Agex: ${a.title}${a.body ? `\n${a.body}` : ''}`;
}
