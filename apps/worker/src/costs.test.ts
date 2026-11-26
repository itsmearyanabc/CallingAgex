import { describe, expect, it } from 'vitest';
import { callCost, DEFAULT_RATES } from './costs';

describe('call cost', () => {
  const usage = {
    model: 'claude-haiku-5-5',
    llm_input_tokens: 20_000,
    llm_output_tokens: 1_000,
    llm_cache_read_tokens: 100_000,
    llm_cache_write_tokens: 4_000,
    stt_seconds: 90,
    tts_chars: 1_200,
  };

  it('adds telephony, speech recognition, speech and the AI model, in paise', () => {
    const c = callCost({ usage, connectedSeconds: 125, providerAmount: null });
    expect(c.telephony_paise).toBe(180); // 3 started minutes × 60
    expect(c.stt_paise).toBe(75); // 90 s at ₹30/hour
    expect(c.tts_paise).toBe(180); // 1,200 chars at ₹15 per 10k
    // $0.002 + $0.0005 + $0.001 + $0.0005 = $0.004 → 34 paise
    expect(c.llm_paise).toBe(34);
    expect(c.total_paise).toBe(469);
    expect(c.telephony_source).toBe('estimate');
  });

  it("uses the provider's reported amount when there is one, converting dollars", () => {
    const c = callCost({ usage: {}, connectedSeconds: 60, providerAmount: 0.012 });
    expect(c).toMatchObject({
      telephony_paise: 102,
      total_paise: 102,
      telephony_source: 'provider',
    });
    const inr = callCost(
      { usage: {}, connectedSeconds: 60, providerAmount: 0.9 },
      { ...DEFAULT_RATES, providerCurrency: 'INR' },
    );
    expect(inr.telephony_paise).toBe(90);
  });

  it('adds the post-call summary at the summary model rate', () => {
    const c = callCost({
      usage: {
        summary_model: 'claude-opus-5-5',
        summary_input_tokens: 1_000,
        summary_output_tokens: 100,
      },
      connectedSeconds: 0,
      providerAmount: null,
    });
    // $0.004 + $0.002 = $0.006 → 51 paise
    expect(c.summary_paise).toBe(51);
    expect(c.total_paise).toBe(51);
  });
});
