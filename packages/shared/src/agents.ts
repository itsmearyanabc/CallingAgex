import { z } from 'zod';

/**
 * Agent configuration the customer builds in the Calling Agex panel (AgentConfigV1).
 * Staff recreate it in the voice provider's studio. Keep limits in sync with the design
 * (DESIGN_STAGES_4-5 §4.2). Bump CONFIG_SCHEMA_VERSION when the shape changes.
 */
export const AGENT_CONFIG_SCHEMA_VERSION = 1;

export const USE_CASES = [
  'lead_qualification',
  'appointment_reminder',
  'payment_reminder',
  'feedback_survey',
  'customer_support',
  'event_invite',
  'custom',
] as const;
export type UseCase = (typeof USE_CASES)[number];

export const USE_CASE_LABELS: Record<UseCase, string> = {
  lead_qualification: 'Lead qualification',
  appointment_reminder: 'Appointment reminder',
  payment_reminder: 'Payment reminder',
  feedback_survey: 'Feedback survey',
  customer_support: 'Customer support',
  event_invite: 'Event invitation',
  custom: 'Custom',
};

export const AGENT_LANGUAGES = ['english', 'hindi', 'hinglish'] as const;
export const VOICE_GENDERS = ['female', 'male'] as const;
export const QUESTION_TYPES = ['text', 'number', 'yes_no', 'date', 'choice'] as const;

const text = (max: number) => z.string().trim().max(max);
const required = (max: number, min = 1) => z.string().trim().min(min).max(max);

export const agentQuestionSchema = z
  .object({
    question: required(200),
    field_key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _ (e.g. budget)'),
    type: z.enum(QUESTION_TYPES),
    choices: z.array(required(60)).max(10).optional(),
  })
  .strict();

/** Draft config: everything optional except basics, so customers can save work in progress. */
export const agentDraftSchema = z
  .object({
    display_name: required(60, 2),
    use_case: z.enum(USE_CASES),
    language: z.enum(AGENT_LANGUAGES),
    voice_gender: z.enum(VOICE_GENDERS),
    agent_persona_name: text(40).optional(),
    company_name: text(200).optional(),
    company_description: text(2000).optional(),
    products_services: text(2000).optional(),
    greeting: text(300).optional(),
    ai_disclosure: text(200).optional(),
    instructions: text(8000).optional(),
    goals: z.array(required(200)).max(5).optional(),
    questions_to_ask: z.array(agentQuestionSchema).max(15).optional(),
    faqs: z
      .array(z.object({ q: required(300), a: required(1000) }).strict())
      .max(30)
      .optional(),
    objection_handling: z
      .array(z.object({ objection: required(300), response: required(1000) }).strict())
      .max(20)
      .optional(),
    do_not_say: z.array(required(200)).max(20).optional(),
    closing_line: text(300).optional(),
    opt_out_line: text(200).optional(),
    notes_for_setup_team: text(1000).optional(),
  })
  .strict();

export type AgentConfig = z.infer<typeof agentDraftSchema>;

/** What must be filled before the agent can be submitted for setup. */
export const agentSubmitSchema = agentDraftSchema.extend({
  company_name: required(200, 2),
  greeting: required(300, 5),
  ai_disclosure: required(200, 10),
  instructions: required(8000, 20),
  goals: z.array(required(200)).min(1).max(5),
  opt_out_line: required(200, 5),
});

export function defaultDisclosure(company?: string): string {
  return `This is an automated AI assistant calling on behalf of ${company?.trim() || 'our company'}.`;
}

/** Field-by-field differences between two configs (for the staff "update" view). */
export function configDiff(
  before: Partial<AgentConfig> | null | undefined,
  after: Partial<AgentConfig>,
): { field: string; before: unknown; after: unknown }[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  const changes: { field: string; before: unknown; after: unknown }[] = [];
  for (const key of keys) {
    const b = (before as Record<string, unknown> | undefined)?.[key];
    const a = (after as Record<string, unknown>)[key];
    if (JSON.stringify(b ?? null) !== JSON.stringify(a ?? null)) {
      changes.push({ field: key, before: b ?? null, after: a ?? null });
    }
  }
  return changes;
}
