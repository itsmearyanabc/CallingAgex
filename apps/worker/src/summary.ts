import Anthropic from '@anthropic-ai/sdk';

/** Model for post-call summaries: accuracy matters more than speed here (not on the live call). */
export const SUMMARY_MODEL = 'claude-opus-5-5';

export interface SummaryResult {
  text: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
}

export interface Summarizer {
  summarize(input: {
    transcript: { role: string; text: string }[];
    answers: Record<string, string>;
    outcome: string | null;
  }): Promise<SummaryResult | null>;
}

const SYSTEM = `You summarise phone calls made by a business's AI calling agent, for the business's staff.
Write 1 to 3 short sentences in plain English, even when the call was in Hindi or Hinglish.
Say what the customer wants or decided, any date, time, budget or other detail they gave, and the next step.
Facts from the transcript only: never guess or add anything. No preamble, no headings, no bullet points.
If the customer barely spoke, say so in one sentence.`;

export function createClaudeSummarizer(client: Anthropic, model = SUMMARY_MODEL): Summarizer {
  return {
    async summarize({ transcript, answers, outcome }) {
      const lines = transcript
        .map((t) => `${t.role === 'agent' ? 'Agent' : 'Customer'}: ${t.text}`)
        .join('\n');
      const extra = [
        outcome ? `Outcome recorded by the agent: ${outcome}` : '',
        Object.keys(answers).length
          ? `Answers recorded by the agent: ${Object.entries(answers)
              .map(([k, v]) => `${k} = ${v}`)
              .join('; ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      const message = await client.messages.create({
        model,
        max_tokens: 2048,
        output_config: { effort: 'low' },
        system: SYSTEM,
        messages: [
          {
            role: 'user',
            content: `<transcript>\n${lines}\n</transcript>${extra ? `\n${extra}` : ''}`,
          },
        ],
      });
      if (message.stop_reason === 'refusal') return null;
      const text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join(' ')
        .trim();
      if (!text) return null;
      return {
        text: text.slice(0, 1000),
        model: message.model,
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
      };
    },
  };
}
