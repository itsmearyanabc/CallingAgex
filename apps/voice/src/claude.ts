import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { CALL_OUTCOMES, type AgentAction, type Brain, type BrainCallbacks } from './adapters';

/**
 * The live conversation runs on Claude Haiku 5.5: the fastest current model, so replies start
 * quickly on the phone. Effort is low (short conversational turns), the agent's instructions are
 * cached, and text streams sentence by sentence into text-to-speech.
 */
export const CONVERSATION_MODEL = 'claude-haiku-5-5';

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'save_answer',
    description:
      'Save the answer the person gave to one of the questions you were asked to collect.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        field_key: { type: 'string', description: 'The field_key of the question.' },
        value: { type: 'string', description: 'The answer, briefly, in English.' },
      },
      required: ['field_key', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_outcome',
    description: 'Record how the call went. Call once, near the end of the call.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        outcome: { type: 'string', enum: [...CALL_OUTCOMES] },
        notes: {
          type: 'string',
          description: 'One short sentence: key details, e.g. the callback time.',
        },
      },
      required: ['outcome', 'notes'],
      additionalProperties: false,
    },
  },
  {
    name: 'end_call',
    description: 'Hang up. Use only after you have said goodbye.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'Why the call is ending, briefly.' } },
      required: ['reason'],
      additionalProperties: false,
    },
  },
];

const actionSchemas = {
  save_answer: z.object({ field_key: z.string().min(1).max(40), value: z.string().max(500) }),
  set_outcome: z.object({ outcome: z.enum(CALL_OUTCOMES), notes: z.string().max(500).optional() }),
  end_call: z.object({ reason: z.string().max(300) }),
};

export interface ClaudeBrainOptions {
  client: Anthropic;
  /** Stable per agent version: cached. */
  systemPrompt: string;
  /** Per call (the contact's details): not cached. */
  callContext: string;
  model?: string;
  /** Usage totals, for cost reports. */
  onUsage?: (usage: Anthropic.Usage, model: string) => void;
}

export function createClaudeBrain(options: ClaudeBrainOptions): Brain {
  const model = options.model ?? CONVERSATION_MODEL;
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: '(The call has connected and the person picked up.)' },
  ];
  const system: Anthropic.TextBlockParam[] = [
    { type: 'text', text: options.systemPrompt, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: options.callContext },
  ];

  return {
    addAgentLine(text) {
      const last = messages[messages.length - 1];
      if (last?.role === 'assistant' && typeof last.content === 'string')
        last.content += ` ${text}`;
      else messages.push({ role: 'assistant', content: text });
    },

    async reply(callerText: string, cb: BrainCallbacks) {
      const last = messages[messages.length - 1];
      // Two utterances in a row (e.g. after an interruption) become one turn.
      if (last?.role === 'user' && typeof last.content === 'string')
        last.content += ` ${callerText}`;
      else messages.push({ role: 'user', content: callerText });

      for (let round = 0; round < 4; round += 1) {
        let spoken = '';
        const stream = options.client.messages.stream(
          {
            model,
            max_tokens: 1024, // phone turns are one or two sentences; headroom for tool calls
            output_config: { effort: 'low' },
            system,
            tools: TOOLS,
            messages,
          },
          { signal: cb.signal },
        );
        stream.on('text', (delta) => {
          spoken += delta;
          cb.onText(delta);
        });
        let message: Anthropic.Message;
        try {
          message = await stream.finalMessage();
        } catch (err) {
          if (cb.signal.aborted) {
            // Interrupted mid-reply: keep what was actually said, so the model knows.
            if (spoken.trim())
              messages.push({ role: 'assistant', content: `${spoken.trim()} …(interrupted)` });
            return { interrupted: true };
          }
          throw err;
        }
        options.onUsage?.(message.usage, message.model);

        if (message.stop_reason === 'refusal') {
          messages.push({ role: 'assistant', content: spoken || '(no reply)' });
          await cb.onAction({ type: 'end_call', reason: 'model declined to continue' });
          return { interrupted: false };
        }
        messages.push({ role: 'assistant', content: message.content });
        const toolUses = message.content.filter(
          (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
        );
        if (toolUses.length === 0 || message.stop_reason !== 'tool_use')
          return { interrupted: false };

        const results: Anthropic.ToolResultBlockParam[] = [];
        let ending = false;
        for (const use of toolUses) {
          const schema = actionSchemas[use.name as keyof typeof actionSchemas];
          const parsed = schema?.safeParse(use.input);
          if (!schema || !parsed?.success) {
            results.push({
              type: 'tool_result',
              tool_use_id: use.id,
              is_error: true,
              content: 'Invalid input.',
            });
            continue;
          }
          const action = { type: use.name, ...parsed.data } as AgentAction;
          if (action.type === 'end_call') ending = true;
          results.push({
            type: 'tool_result',
            tool_use_id: use.id,
            content: await cb.onAction(action),
          });
        }
        messages.push({ role: 'user', content: results });
        // After hanging up there is nothing more to say.
        if (ending) return { interrupted: false };
      }
      return { interrupted: false };
    },
  };
}
