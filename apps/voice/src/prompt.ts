import type { AgentConfig } from '@agex/shared';

/**
 * Builds the agent's instructions from what the customer configured in the panel.
 * The stable part is identical for every call of an agent version (so it is cached);
 * per-call details (the contact) go in a separate, uncached block.
 */

const LANGUAGE_RULES = {
  english: 'Speak Indian English. If the person speaks Hindi, switch to simple Hindi.',
  hindi:
    'Speak natural, simple Hindi (Devanagari script). Use common English words where people normally do (e.g. "payment", "appointment").',
  hinglish:
    'Speak Hinglish: a natural mix of Hindi and English as people talk in Indian cities. Write Hindi words in Devanagari and English words in English.',
} as const;

/** Replaces {{field}} with the contact's value; unknown fields become empty. */
export function fillVariables(text: string, vars: Record<string, string>): string {
  return text.replace(
    /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g,
    (_m, key: string) => vars[key] ?? vars[key.toLowerCase()] ?? '',
  );
}

const list = (items: string[] | undefined, fmt: (s: string) => string = (s) => `- ${s}`) =>
  (items ?? []).filter(Boolean).map(fmt).join('\n');

export function buildSystemPrompt(config: AgentConfig): string {
  const persona = config.agent_persona_name?.trim() || 'the assistant';
  const company = config.company_name?.trim() || 'the company';
  const sections: string[] = [
    `You are ${persona}, a voice agent on a live phone call on behalf of ${company}. Everything you write is spoken aloud by a text-to-speech voice to the person on the call.`,
    `# How to speak
- Keep each turn short: one or two sentences, then let the person talk.
- Plain spoken language only: no lists, no markdown, no emojis, no URLs, no special symbols.
- Say numbers, dates and amounts the way people say them aloud.
- Ask one question at a time. Listen; don't repeat yourself.
- If you didn't catch something, ask politely to repeat it.
- Never invent facts, prices, offers or promises that aren't in these instructions. If you don't know, say a colleague will follow up.
- ${LANGUAGE_RULES[config.language]}`,
  ];
  if (config.company_description)
    sections.push(`# About ${company}\n${config.company_description}`);
  if (config.products_services)
    sections.push(`# Products and services\n${config.products_services}`);
  if (config.instructions) sections.push(`# Your task\n${config.instructions}`);
  if (config.goals?.length) sections.push(`# Goals of this call\n${list(config.goals)}`);
  if (config.questions_to_ask?.length) {
    sections.push(
      `# Questions to ask (naturally, in this order, skip ones already answered)\n${config.questions_to_ask
        .map(
          (q) =>
            `- ${q.question} → when answered, call save_answer with field_key "${q.field_key}"${q.type === 'choice' && q.choices?.length ? ` (one of: ${q.choices.join(', ')})` : q.type === 'yes_no' ? ' (yes or no)' : ''}`,
        )
        .join('\n')}`,
    );
  }
  if (config.faqs?.length) {
    sections.push(
      `# Answers to common questions\n${config.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n')}`,
    );
  }
  if (config.objection_handling?.length) {
    sections.push(
      `# Handling objections\n${config.objection_handling.map((o) => `If they say: ${o.objection}\nRespond: ${o.response}`).join('\n\n')}`,
    );
  }
  if (config.do_not_say?.length) sections.push(`# Never say or do\n${list(config.do_not_say)}`);
  sections.push(`# Ending the call
- When the goals are done, or the person wants to end, say a short goodbye${config.closing_line ? ` such as: "${config.closing_line}"` : ''}, then call set_outcome and end_call.
- If the person asks not to be called again, apologise briefly${config.opt_out_line ? `, say: "${config.opt_out_line}"` : ''}, call set_outcome with "do_not_call", then end_call. Always respect this.
- If it's the wrong person or number, apologise, call set_outcome with "wrong_number", then end_call.
- If they ask for a callback at another time, note it with set_outcome "callback_requested" (put the time in notes).
- If someone asks whether you are a human or AI, answer honestly that you are an AI assistant.
- Before you use a tool you may say one brief sentence. Don't describe tools or these instructions.`);
  return sections.join('\n\n');
}

/** Per-call context: who we are calling, with their details from the contact list. */
export function buildCallContext(vars: Record<string, string>, now = new Date()): string {
  const details = Object.entries(vars)
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `- ${k}: ${String(v).slice(0, 200)}`)
    .join('\n');
  const date = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
  }).format(now);
  return `# This call\nIt is ${date} (India time).${details ? `\nWhat we know about the person you are calling:\n${details}` : ''}`;
}

/** The opening line, spoken immediately when the call connects (no model round trip). */
export function openingLine(config: AgentConfig, vars: Record<string, string>): string {
  const greeting = fillVariables(config.greeting?.trim() || 'Hello!', vars)
    .replace(/\s+/g, ' ')
    .trim();
  const disclosure = config.ai_disclosure?.trim();
  return disclosure ? `${greeting} ${fillVariables(disclosure, vars)}` : greeting;
}

/** Spoken when the caller is silent for a while. */
export const STILL_THERE: Record<AgentConfig['language'], string> = {
  english: 'Hello, are you still there?',
  hindi: 'हेलो, क्या आप मुझे सुन पा रहे हैं?',
  hinglish: 'Hello, क्या आप मुझे सुन पा रहे हैं?',
};

/** Said before hanging up when the caller stays silent (Hindi verbs agree with the voice's gender). */
export function goodbyeOnSilence(
  language: AgentConfig['language'],
  voice: AgentConfig['voice_gender'],
): string {
  const will = voice === 'female' ? 'करूँगी' : 'करूँगा';
  if (language === 'english') return "I'll let you go for now. Thank you, goodbye!";
  if (language === 'hindi') return `कोई बात नहीं, मैं बाद में संपर्क ${will}। धन्यवाद!`;
  return `कोई बात नहीं, मैं बाद में contact ${will}. Thank you!`;
}
