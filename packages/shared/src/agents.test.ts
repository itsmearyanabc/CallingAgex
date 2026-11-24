import { describe, expect, it } from 'vitest';
import { agentDraftSchema, agentSubmitSchema, configDiff, defaultDisclosure } from './agents';
import { normalizeIndianPhone } from './phone';

const minimal = {
  display_name: 'Priya',
  use_case: 'lead_qualification',
  language: 'hinglish',
  voice_gender: 'female',
} as const;

describe('agent config', () => {
  it('drafts can be saved with only the basics', () => {
    expect(agentDraftSchema.parse(minimal)).toEqual(minimal);
  });

  it('submission requires disclosure, opt-out handling, script and goals', () => {
    const result = agentSubmitSchema.safeParse(minimal);
    expect(result.success).toBe(false);
    const fields = result.success ? [] : result.error.issues.map((i) => i.path[0]);
    expect(fields).toEqual(
      expect.arrayContaining([
        'company_name',
        'greeting',
        'ai_disclosure',
        'instructions',
        'goals',
        'opt_out_line',
      ]),
    );

    const complete = {
      ...minimal,
      company_name: 'ABC Motors',
      greeting: 'Namaste! Am I speaking with you about the car enquiry?',
      ai_disclosure: defaultDisclosure('ABC Motors'),
      instructions: 'Ask about budget and preferred model, then offer a showroom visit.',
      goals: ['Book a showroom visit'],
      opt_out_line: 'Sure, we will not call you again. Thank you!',
    };
    expect(agentSubmitSchema.safeParse(complete).success).toBe(true);
  });

  it('rejects unknown fields and bad field keys', () => {
    expect(agentDraftSchema.safeParse({ ...minimal, hacked: true }).success).toBe(false);
    expect(
      agentDraftSchema.safeParse({
        ...minimal,
        questions_to_ask: [{ question: 'Budget?', field_key: 'Budget Amount', type: 'number' }],
      }).success,
    ).toBe(false);
  });

  it('lists changed fields between versions', () => {
    expect(configDiff({ ...minimal, greeting: 'Hi' }, { ...minimal, greeting: 'Hello' })).toEqual([
      { field: 'greeting', before: 'Hi', after: 'Hello' },
    ]);
  });
});

describe('normalizeIndianPhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['(022) 2345-6789', '+912223456789'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeIndianPhone(input)).toEqual({ ok: true, e164: expected });
  });

  it.each([
    ['', 'empty'],
    ['12345', 'invalid'],
    ['1234567890', 'invalid'],
    ['+14155552671', 'country_not_allowed'],
  ])('%s is rejected (%s)', (input, reason) => {
    expect(normalizeIndianPhone(input)).toEqual({ ok: false, reason });
  });
});
