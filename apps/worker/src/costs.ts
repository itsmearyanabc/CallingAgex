/**
 * What a call really cost us, in paise: telephony + speech recognition + speech + AI model.
 * Used for margin reports (the ledger's cost per minute), never for what the customer pays.
 *
 * Rates are configurable (env) because vendor prices change; defaults are list-price estimates.
 */

export interface CostRates {
  /** Telephony per connected minute when the provider doesn't report an amount. */
  telephonyPaisePerMinute: number;
  /** Currency of the provider's reported call amount. */
  providerCurrency: 'INR' | 'USD';
  sttPaisePerHour: number;
  ttsPaisePer10kChars: number;
  usdInr: number;
}

export const DEFAULT_RATES: CostRates = {
  telephonyPaisePerMinute: 60,
  providerCurrency: 'USD',
  sttPaisePerHour: 3000,
  ttsPaisePer10kChars: 1500,
  usdInr: 85,
};

/** US dollars per million tokens: input, output, cache read, cache write (5-minute). */
const MODEL_USD_PER_MTOK: Record<string, [number, number, number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
  'claude-opus-5-5': [4, 20, 0.2, 5],
};

export interface CallUsage {
  model?: string | null;
  llm_input_tokens?: number;
  llm_output_tokens?: number;
  llm_cache_read_tokens?: number;
  llm_cache_write_tokens?: number;
  stt_seconds?: number;
  tts_chars?: number;
  /** The post-call summary (a separate model call). */
  summary_model?: string | null;
  summary_input_tokens?: number;
  summary_output_tokens?: number;
}

export interface CostBreakdown {
  telephony_paise: number;
  stt_paise: number;
  tts_paise: number;
  llm_paise: number;
  summary_paise: number;
  total_paise: number;
  telephony_source: 'provider' | 'estimate';
}

function modelPaise(
  model: string | null | undefined,
  tokens: [number, number, number, number],
  usdInr: number,
): number {
  if (!model) return 0;
  // Dated or suffixed ids ("claude-haiku-5-5-2026…") price like their base model.
  const key = Object.keys(MODEL_USD_PER_MTOK).find((k) => model.startsWith(k));
  const rate = key ? MODEL_USD_PER_MTOK[key]! : MODEL_USD_PER_MTOK['claude-opus-5-5']!;
  const usd = tokens.reduce((sum, n, i) => sum + (n * rate[i]!) / 1_000_000, 0);
  return usd * usdInr * 100;
}

export function callCost(
  input: { usage: CallUsage; connectedSeconds: number; providerAmount: number | null },
  rates: CostRates = DEFAULT_RATES,
): CostBreakdown {
  const u = input.usage;
  const telephony =
    input.providerAmount != null
      ? input.providerAmount * (rates.providerCurrency === 'USD' ? rates.usdInr : 1) * 100
      : Math.ceil(input.connectedSeconds / 60) * rates.telephonyPaisePerMinute;
  const stt = ((u.stt_seconds ?? 0) / 3600) * rates.sttPaisePerHour;
  const tts = ((u.tts_chars ?? 0) / 10_000) * rates.ttsPaisePer10kChars;
  const llm = modelPaise(
    u.model,
    [
      u.llm_input_tokens ?? 0,
      u.llm_output_tokens ?? 0,
      u.llm_cache_read_tokens ?? 0,
      u.llm_cache_write_tokens ?? 0,
    ],
    rates.usdInr,
  );
  const summary = modelPaise(
    u.summary_model,
    [u.summary_input_tokens ?? 0, u.summary_output_tokens ?? 0, 0, 0],
    rates.usdInr,
  );
  const parts = [telephony, stt, tts, llm, summary].map((p) => Math.round(p * 100) / 100);
  const [t, s, sp, l, sm] = parts as [number, number, number, number, number];
  return {
    telephony_paise: t,
    stt_paise: s,
    tts_paise: sp,
    llm_paise: l,
    summary_paise: sm,
    total_paise: Math.ceil(t + s + sp + l + sm),
    telephony_source: input.providerAmount != null ? 'provider' : 'estimate',
  };
}
