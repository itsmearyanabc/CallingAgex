/**
 * Contracts between the call session and the services it uses. The session never knows which
 * vendor is behind them, so speech or AI providers can be swapped without touching call logic.
 * All audio is 8 kHz μ-law, base64-encoded (what the phone network streams).
 */

export interface SttEvents {
  /** The caller started talking (used to interrupt the agent). */
  onSpeechStart(): void;
  onPartial(text: string): void;
  /** A finished utterance. */
  onFinal(text: string): void;
  onError(error: Error): void;
}

export interface SttConnection {
  sendAudio(base64Mulaw: string): void;
  close(): void;
}

export interface SpeechToText {
  open(options: { language: SpeechLanguage }, events: SttEvents): Promise<SttConnection>;
}

export interface TtsConnection {
  /**
   * Speaks one piece of text; calls onAudio for each audio chunk and resolves when done.
   * `isCancelled` is checked for every chunk: once it returns true, chunks are dropped.
   */
  say(
    text: string,
    onAudio: (base64Mulaw: string) => void,
    isCancelled: () => boolean,
  ): Promise<void>;
  close(): void;
}

export interface TextToSpeech {
  open(options: { language: SpeechLanguage; voice: VoiceGender }): Promise<TtsConnection>;
}

export type SpeechLanguage = 'english' | 'hindi' | 'hinglish';
export type VoiceGender = 'female' | 'male';

/** What the agent can do during a call (besides talking). */
export type AgentAction =
  | { type: 'save_answer'; field_key: string; value: string }
  | { type: 'set_outcome'; outcome: CallOutcome; notes?: string }
  | { type: 'end_call'; reason: string };

export const CALL_OUTCOMES = [
  'interested',
  'not_interested',
  'callback_requested',
  'do_not_call',
  'wrong_number',
  'completed',
  'other',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export interface BrainCallbacks {
  /** Text the agent says, streamed as it's written. */
  onText(delta: string): void;
  /** An action; the returned string goes back to the model as the tool result. */
  onAction(action: AgentAction): Promise<string>;
  signal: AbortSignal;
}

/** The conversation model. Keeps the call's history itself. */
export interface Brain {
  /** Records what the agent said without the model (e.g. the opening line). */
  addAgentLine(text: string): void;
  /** The caller said something: produce the agent's reply (and any actions). */
  reply(callerText: string, callbacks: BrainCallbacks): Promise<{ interrupted: boolean }>;
}
