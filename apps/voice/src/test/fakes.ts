import type {
  AgentAction,
  Brain,
  BrainCallbacks,
  SpeechToText,
  SttEvents,
  TextToSpeech,
} from '../adapters';

/** Speech-to-text the test drives: call `final("...")` as if the caller spoke. */
export class FakeStt implements SpeechToText {
  events: SttEvents | null = null;
  audioChunks = 0;
  closed = false;
  async open(_o: unknown, events: SttEvents) {
    this.events = events;
    return {
      sendAudio: () => {
        this.audioChunks += 1;
      },
      close: () => {
        this.closed = true;
      },
    };
  }
  speechStart() {
    this.events!.onSpeechStart();
  }
  final(text: string) {
    this.events!.onFinal(text);
  }
}

/** Text-to-speech that returns two tagged audio chunks per sentence. */
export class FakeTts implements TextToSpeech {
  spoken: string[] = [];
  async open() {
    return {
      say: async (text: string, onAudio: (b64: string) => void, isCancelled: () => boolean) => {
        this.spoken.push(text);
        for (const part of [1, 2]) {
          await new Promise((r) => setTimeout(r, 2));
          if (!isCancelled()) onAudio(Buffer.from(`${text}#${part}`).toString('base64'));
        }
      },
      close: () => undefined,
    };
  }
}

export type Step =
  { say: string; delayMs?: number } | { action: AgentAction } | { waitForAbort: true };

/** A conversation model that follows a script: one list of steps per caller turn. */
export class ScriptedBrain implements Brain {
  agentLines: string[] = [];
  heard: string[] = [];
  aborted = 0;
  constructor(private readonly turns: Step[][]) {}
  addAgentLine(text: string) {
    this.agentLines.push(text);
  }
  async reply(text: string, cb: BrainCallbacks) {
    this.heard.push(text);
    const steps = this.turns.shift() ?? [];
    for (const step of steps) {
      if (cb.signal.aborted) break;
      if ('say' in step) {
        // Stream the text in small pieces, like the real model.
        for (const word of step.say.split(/(?<= )/)) {
          if (cb.signal.aborted) break;
          cb.onText(word);
          await new Promise((r) => setTimeout(r, step.delayMs ?? 1));
        }
      } else if ('action' in step) {
        await cb.onAction(step.action);
      } else {
        await new Promise<void>((resolve) =>
          cb.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      }
    }
    if (cb.signal.aborted) this.aborted += 1;
    return { interrupted: cb.signal.aborted };
  }
}
