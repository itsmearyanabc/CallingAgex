import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { AgentAction } from './adapters';
import { CONVERSATION_MODEL, createClaudeBrain } from './claude';

type Reply = {
  text?: string;
  tools?: { name: string; input: unknown }[];
  stop?: Anthropic.StopReason;
  hang?: boolean;
};

/** Stands in for the SDK client: each stream() call plays the next scripted reply. */
function fakeClient(replies: Reply[]) {
  const requests: Anthropic.MessageStreamParams[] = [];
  const client = {
    messages: {
      stream(params: Anthropic.MessageStreamParams, opts?: { signal?: AbortSignal }) {
        // Snapshot: the brain keeps appending to the same array afterwards.
        requests.push(structuredClone(params));
        const reply = replies.shift() ?? { text: '' };
        let onText: ((t: string) => void) | null = null;
        return {
          on(_e: 'text', fn: (t: string) => void) {
            onText = fn;
            return this;
          },
          async finalMessage() {
            for (const w of (reply.text ?? '').split(/(?<= )/)) if (w) onText?.(w);
            if (reply.hang) {
              await new Promise((_r, reject) =>
                opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
                  once: true,
                }),
              );
            }
            const content: unknown[] = [];
            if (reply.text) content.push({ type: 'text', text: reply.text });
            (reply.tools ?? []).forEach((t, i) =>
              content.push({ type: 'tool_use', id: `tu_${i}`, name: t.name, input: t.input }),
            );
            return {
              content,
              stop_reason: reply.stop ?? (reply.tools?.length ? 'tool_use' : 'end_turn'),
              usage: { input_tokens: 10, output_tokens: 5 },
            } as unknown as Anthropic.Message;
          },
        };
      },
    },
  };
  return { client: client as unknown as Anthropic, requests };
}

function callbacks(signal = new AbortController().signal) {
  const said: string[] = [];
  const actions: AgentAction[] = [];
  return {
    said,
    actions,
    cb: {
      signal,
      onText: (t: string) => said.push(t),
      onAction: async (a: AgentAction) => {
        actions.push(a);
        return 'ok';
      },
    },
  };
}

describe('Claude conversation model', () => {
  it('uses the fast model at low effort, caches the agent instructions, and keeps the call context separate', async () => {
    const { client, requests } = fakeClient([{ text: 'Ji, bataiye. ' }]);
    const brain = createClaudeBrain({ client, systemPrompt: 'AGENT', callContext: 'CALL' });
    brain.addAgentLine('Namaste!');
    const { said, cb } = callbacks();
    await brain.reply('Haan?', cb);
    expect(said.join('')).toBe('Ji, bataiye. ');
    const req = requests[0]!;
    expect(req.model).toBe(CONVERSATION_MODEL);
    expect(req.output_config).toEqual({ effort: 'low' });
    expect(req.system).toEqual([
      { type: 'text', text: 'AGENT', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'CALL' },
    ]);
    expect(req.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect((req.tools as Anthropic.Tool[]).every((t) => t.strict)).toBe(true);
  });

  it('runs tools, sends results back, and continues until the reply is complete', async () => {
    const { client, requests } = fakeClient([
      {
        text: 'Noted. ',
        tools: [{ name: 'save_answer', input: { field_key: 'timeline', value: 'February' } }],
      },
      { text: 'Anything else? ' },
    ]);
    const brain = createClaudeBrain({ client, systemPrompt: 'A', callContext: 'C' });
    const { said, actions, cb } = callbacks();
    await brain.reply('February.', cb);
    expect(actions).toEqual([{ type: 'save_answer', field_key: 'timeline', value: 'February' }]);
    expect(said.join('')).toBe('Noted. Anything else? ');
    const second = requests[1]!.messages;
    const last = second[second.length - 1]!;
    expect(last.role).toBe('user');
    expect((last.content as Anthropic.ToolResultBlockParam[])[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'tu_0',
      content: 'ok',
    });
  });

  it('rejects invalid tool input without running it; stops after end_call', async () => {
    const { client, requests } = fakeClient([
      {
        text: 'Bye. ',
        tools: [
          { name: 'set_outcome', input: { outcome: 'made_up', notes: '' } },
          { name: 'end_call', input: { reason: 'done' } },
        ],
      },
    ]);
    const brain = createClaudeBrain({ client, systemPrompt: 'A', callContext: 'C' });
    const { actions, cb } = callbacks();
    await brain.reply('Bye', cb);
    expect(actions).toEqual([{ type: 'end_call', reason: 'done' }]);
    expect(requests).toHaveLength(1); // no further model call after hanging up
  });

  it('a refusal ends the call politely instead of leaving silence', async () => {
    const { client } = fakeClient([{ text: '', stop: 'refusal' }]);
    const brain = createClaudeBrain({ client, systemPrompt: 'A', callContext: 'C' });
    const { actions, cb } = callbacks();
    await brain.reply('…', cb);
    expect(actions[0]).toMatchObject({ type: 'end_call' });
  });

  it('when interrupted, remembers only what was actually said', async () => {
    const { client, requests } = fakeClient([
      { text: 'Hamare paas teen ', hang: true },
      { text: 'Ji? ' },
    ]);
    const brain = createClaudeBrain({ client, systemPrompt: 'A', callContext: 'C' });
    const ctrl = new AbortController();
    const first = brain.reply('Flats?', callbacks(ctrl.signal).cb);
    await new Promise((r) => setTimeout(r, 5));
    ctrl.abort();
    expect(await first).toEqual({ interrupted: true });
    await brain.reply('Ek minute', callbacks().cb);
    const msgs = requests[1]!.messages;
    expect(msgs[msgs.length - 2]).toEqual({
      role: 'assistant',
      content: 'Hamare paas teen …(interrupted)',
    });
    expect(msgs[msgs.length - 1]).toEqual({ role: 'user', content: 'Ek minute' });
  });
});
