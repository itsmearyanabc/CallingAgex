import type { AgentConfig } from '@agex/shared';
import type WebSocket from 'ws';
import type {
  AgentAction,
  Brain,
  SttConnection,
  SpeechToText,
  TextToSpeech,
  TtsConnection,
} from './adapters';
import { goodbyeOnSilence, STILL_THERE } from './prompt';

/**
 * One live phone call: phone audio in → speech-to-text → model → text-to-speech → phone audio out.
 *
 * - The agent speaks sentence by sentence as the model writes, so the first words start early.
 * - If the caller starts talking while the agent speaks, the agent stops at once (barge-in):
 *   queued audio is cleared on the phone and the model's reply is cancelled.
 * - Hang-up happens only after the goodbye has actually finished playing on the phone.
 */

export interface CallContext {
  voiceCallId: string;
  config: AgentConfig;
  opening: string;
  maxSeconds: number;
}

export interface CallStore {
  appendTurn(voiceCallId: string, role: 'agent' | 'caller', text: string): Promise<void>;
  saveAnswer(voiceCallId: string, key: string, value: string): Promise<void>;
  setOutcome(voiceCallId: string, outcome: string, notes: string | null): Promise<void>;
  streamEnded(voiceCallId: string, reason: string, usage: CallUsage): Promise<void>;
}

/** What a call consumed, for its real cost (recorded when the stream ends). */
export interface CallUsage {
  model: string | null;
  llm_input_tokens: number;
  llm_output_tokens: number;
  llm_cache_read_tokens: number;
  llm_cache_write_tokens: number;
  /** Caller audio sent to speech recognition. */
  stt_seconds: number;
  /** Characters turned into speech. */
  tts_chars: number;
}

export function newUsage(model: string | null = null): CallUsage {
  return {
    model,
    llm_input_tokens: 0,
    llm_output_tokens: 0,
    llm_cache_read_tokens: 0,
    llm_cache_write_tokens: 0,
    stt_seconds: 0,
    tts_chars: 0,
  };
}

export interface SessionDeps {
  stt: SpeechToText;
  tts: TextToSpeech;
  brain: Brain;
  store: CallStore;
  log: {
    info(o: object, m: string): void;
    warn(o: object, m: string): void;
    error(o: object, m: string): void;
  };
  /** Silence before "are you still there?" (ms). */
  idleMs?: number;
  /** Shared with the brain, which adds its token usage. */
  usage?: CallUsage;
}

/**
 * Splits streamed text into speakable pieces. A sentence ends at . ! ? or । followed by a space
 * (so "3.5" or "Rs.500" mid-stream never splits); a long clause is cut at a comma.
 */
export function takeSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  for (;;) {
    const m = /[.!?।]+(?=\s)/.exec(rest);
    if (m) {
      const piece = rest.slice(0, m.index + m[0].length).trim();
      rest = rest.slice(m.index + m[0].length).replace(/^\s+/, '');
      if (piece) sentences.push(piece);
      continue;
    }
    if (rest.length > 140) {
      const cut = rest.lastIndexOf(', ', 140);
      if (cut > 40) {
        sentences.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 2);
        continue;
      }
    }
    return { sentences, rest };
  }
}

export class CallSession {
  private stt: SttConnection | null = null;
  private tts: TtsConnection | null = null;
  private streamId = '';
  private generation = 0;
  private abort: AbortController | null = null;
  private replying: Promise<void> = Promise.resolve();
  private pending = new Set<string>();
  private speakingQueue = 0;
  private checkpointSeq = 0;
  private endRequested = false;
  private endReason = 'agent ended the call';
  private ended = false;
  private sttBytes = 0;
  private writes: Promise<void> = Promise.resolve();
  readonly usage: CallUsage;
  private silenceStrikes = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private maxTimer: NodeJS.Timeout | null = null;
  private readonly idleMs: number;

  constructor(
    private readonly ws: WebSocket,
    private readonly ctx: CallContext,
    private readonly deps: SessionDeps,
  ) {
    this.idleMs = deps.idleMs ?? 9000;
    this.usage = deps.usage ?? newUsage();
  }

  /** Open speech services right away (before Plivo's "start" message) to save time. */
  async begin(): Promise<void> {
    const { config } = this.ctx;
    const [stt, tts] = await Promise.all([
      this.deps.stt.open(
        { language: config.language },
        {
          onSpeechStart: () => this.onCallerSpeech(''),
          onPartial: (text) => this.onCallerSpeech(text),
          onFinal: (text) => this.onCallerFinal(text),
          onError: (err) => {
            this.deps.log.error({ err, call: this.ctx.voiceCallId }, 'speech recognition failed');
            void this.finish('speech recognition error');
          },
        },
      ),
      this.deps.tts.open({ language: config.language, voice: config.voice_gender }),
    ]);
    this.stt = stt;
    this.tts = tts;
    this.maxTimer = setTimeout(
      () =>
        void this.endWithGoodbye(
          goodbyeOnSilence(config.language, config.voice_gender),
          'time limit',
        ),
      this.ctx.maxSeconds * 1000,
    );
  }

  /** Messages from the phone stream. */
  handle(raw: string): void {
    let msg: {
      event?: string;
      start?: { streamId?: string };
      media?: { payload?: string; track?: string };
      name?: string;
      streamId?: string;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.event) {
      case 'start':
        this.streamId = msg.start?.streamId ?? '';
        this.deps.brain.addAgentLine(this.ctx.opening);
        this.record('agent', this.ctx.opening);
        void this.speak(this.ctx.opening, this.generation);
        break;
      case 'media':
        if (msg.media?.payload && msg.media.track !== 'outbound' && this.stt) {
          this.sttBytes += (msg.media.payload.length * 3) / 4; // base64 → μ-law bytes (8000/s)
          this.stt.sendAudio(msg.media.payload);
        }
        break;
      case 'playedStream':
        if (msg.name) {
          this.pending.delete(msg.name);
          this.afterAudio();
        }
        break;
      case 'stop':
        void this.finish('stream stopped');
        break;
      default:
        break;
    }
  }

  private send(message: object) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  private get speaking(): boolean {
    return this.speakingQueue > 0 || this.pending.size > 0;
  }

  /** Speaks one piece of text; audio is dropped if the generation changed (interrupted). */
  private async speak(text: string, gen: number): Promise<void> {
    if (!this.tts || this.ended) return;
    this.clearIdle();
    this.speakingQueue += 1;
    this.usage.tts_chars += text.length;
    try {
      await this.tts.say(
        text,
        (payload) => {
          if (gen === this.generation) {
            this.send({
              event: 'playAudio',
              media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload },
            });
          }
        },
        () => gen !== this.generation || this.ended,
      );
      if (gen === this.generation && !this.ended) {
        const name = `g${gen}-${(this.checkpointSeq += 1)}`;
        this.pending.add(name);
        this.send({ event: 'checkpoint', streamId: this.streamId, name });
      }
    } finally {
      this.speakingQueue -= 1;
      this.afterAudio();
    }
  }

  /** Called whenever audio finishes playing (or a piece was skipped). */
  private afterAudio() {
    if (this.speaking || this.ended) return;
    if (this.endRequested) {
      void this.finish(this.endReason);
      return;
    }
    this.armIdle();
  }

  private interrupt() {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
    this.pending.clear();
    this.send({ event: 'clearAudio', streamId: this.streamId });
  }

  private onCallerSpeech(partial: string) {
    this.clearIdle();
    if (this.endRequested || this.ended) return;
    // VAD start, or a partial transcript with real words, while the agent is talking.
    if (this.speaking && (partial === '' || partial.trim().length >= 3)) this.interrupt();
  }

  private onCallerFinal(text: string) {
    if (this.ended || this.endRequested) return;
    this.clearIdle();
    this.silenceStrikes = 0;
    this.record('caller', text);
    if (this.abort) this.interrupt(); // still thinking about the previous turn: start over with both
    const gen = this.generation;
    const controller = new AbortController();
    this.abort = controller;
    this.replying = this.replying.then(() => this.runReply(text, gen, controller));
  }

  private async runReply(text: string, gen: number, controller: AbortController) {
    if (controller.signal.aborted || this.ended) return;
    let buffer = '';
    let said = '';
    const pieces: Promise<void>[] = [];
    try {
      const { interrupted } = await this.deps.brain.reply(text, {
        signal: controller.signal,
        onText: (delta) => {
          buffer += delta;
          const { sentences, rest } = takeSentences(buffer);
          buffer = rest;
          for (const s of sentences) {
            said += `${s} `;
            pieces.push(this.speak(s, gen));
          }
        },
        onAction: (action) => this.onAction(action),
      });
      if (!interrupted && buffer.trim()) {
        said += buffer.trim();
        pieces.push(this.speak(buffer.trim(), gen));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      this.deps.log.error({ err, call: this.ctx.voiceCallId }, 'conversation model failed');
      const sorry =
        this.ctx.config.language === 'english'
          ? "Sorry, I'm having a technical problem. Someone will call you back. Goodbye!"
          : 'माफ़ कीजिए, अभी तकनीकी दिक्कत है। हम आपको दोबारा कॉल करेंगे। धन्यवाद!';
      await this.endWithGoodbye(sorry, 'model error');
      return;
    } finally {
      if (this.abort === controller) this.abort = null;
    }
    if (said.trim()) this.record('agent', said.trim());
    await Promise.all(pieces);
    this.afterAudio();
  }

  private async onAction(action: AgentAction): Promise<string> {
    const id = this.ctx.voiceCallId;
    switch (action.type) {
      case 'save_answer':
        await this.deps.store.saveAnswer(id, action.field_key, action.value);
        return 'Saved.';
      case 'set_outcome':
        await this.deps.store.setOutcome(id, action.outcome, action.notes ?? null);
        return 'Recorded.';
      case 'end_call':
        this.endRequested = true;
        this.deps.log.info({ call: id, reason: action.reason }, 'agent is ending the call');
        return 'The call will end after your last words are spoken. Do not say anything else.';
    }
  }

  private async endWithGoodbye(text: string, reason: string) {
    if (this.ended) return;
    this.interrupt();
    this.endRequested = true;
    this.endReason = reason;
    this.record('agent', text);
    await this.speak(text, this.generation);
    if (!this.speaking) void this.finish(reason);
  }

  private armIdle() {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      if (this.ended || this.speaking) return;
      this.silenceStrikes += 1;
      const { language, voice_gender } = this.ctx.config;
      if (this.silenceStrikes === 1) {
        this.deps.brain.addAgentLine(STILL_THERE[language]);
        this.record('agent', STILL_THERE[language]);
        void this.speak(STILL_THERE[language], this.generation);
      } else {
        void this.endWithGoodbye(goodbyeOnSilence(language, voice_gender), 'no response');
      }
    }, this.idleMs);
  }

  private clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** Saves a transcript line. Lines are written one after another, so their order is kept. */
  private record(role: 'agent' | 'caller', text: string): void {
    this.writes = this.writes
      .then(() => this.deps.store.appendTurn(this.ctx.voiceCallId, role, text))
      .catch((err: unknown) => this.deps.log.warn({ err }, 'could not save a transcript line'));
  }

  /** Ends the call: closing the audio stream makes the phone network hang up. */
  async finish(reason: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.clearIdle();
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.abort?.abort();
    this.stt?.close();
    this.tts?.close();
    try {
      await this.writes;
      this.usage.stt_seconds = Math.round(this.sttBytes / 8000);
      await this.deps.store.streamEnded(this.ctx.voiceCallId, reason, this.usage);
    } catch (err) {
      this.deps.log.warn({ err }, 'could not record stream end');
    }
    if (this.ws.readyState === 1) this.ws.close(1000, 'call ended');
  }
}
