import WebSocket from 'ws';
import type {
  SpeechLanguage,
  SpeechToText,
  SttConnection,
  SttEvents,
  TextToSpeech,
  TtsConnection,
  VoiceGender,
} from './adapters';

/**
 * Sarvam speech (Hindi, English, Hinglish). Both directions use 8 kHz μ-law, exactly what the
 * phone stream carries, so no audio conversion happens here.
 * STT: realtime WebSocket (saaras:v4, VAD endpointing). TTS: streaming WebSocket (bulbul:v4-flash).
 */

const LANGUAGE_CODE: Record<SpeechLanguage, string> = {
  english: 'en-IN',
  hindi: 'hi-IN',
  hinglish: 'hi-IN', // the model handles Hindi-English code-mixing
};

/** Default voices; override per deployment with SARVAM_VOICE_FEMALE / SARVAM_VOICE_MALE. */
export const DEFAULT_VOICES: Record<VoiceGender, string> = {
  female: 'simran_hi_assistant',
  male: 'shubh_hi_customer',
};

export interface SarvamOptions {
  apiKey: string;
  sttUrl?: string;
  ttsUrl?: string;
  voices?: Partial<Record<VoiceGender, string>>;
}

function openSocket(url: string, apiKey: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: { 'api-subscription-key': apiKey },
      handshakeTimeout: 5000,
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

export function createSarvamStt(options: SarvamOptions): SpeechToText {
  const base = options.sttUrl ?? 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
  return {
    async open({ language }, events: SttEvents): Promise<SttConnection> {
      const url = new URL(base);
      url.searchParams.set('model', 'saaras:v4');
      url.searchParams.set('language_code', LANGUAGE_CODE[language]);
      url.searchParams.set('encoding', 'mulaw');
      url.searchParams.set('sample_rate', '8000');
      url.searchParams.set('stream_type', 'fast');
      url.searchParams.set('endpointing', 'vad');
      const ws = await openSocket(url.toString(), options.apiKey);
      ws.on('message', (raw) => {
        let msg: {
          type?: string;
          event?: string;
          text?: string;
          message?: string;
          is_fatal?: boolean;
        };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const type = msg.type ?? msg.event;
        if (type === 'vad.speech_start') events.onSpeechStart();
        else if (type === 'transcript.partial' && msg.text) events.onPartial(msg.text);
        else if (type === 'transcript.final' && msg.text?.trim()) events.onFinal(msg.text.trim());
        else if (type === 'error' && msg.is_fatal)
          events.onError(new Error(msg.message ?? 'speech recognition error'));
      });
      ws.on('error', (err) => events.onError(err));
      return {
        sendAudio(base64Mulaw) {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(JSON.stringify({ event: 'audio_input', audio: base64Mulaw }));
        },
        close() {
          ws.close();
        },
      };
    },
  };
}

export function createSarvamTts(options: SarvamOptions): TextToSpeech {
  const base = options.ttsUrl ?? 'wss://api.sarvam.ai/text-to-speech/ws';
  return {
    async open({ language, voice }): Promise<TtsConnection> {
      const url = new URL(base);
      url.searchParams.set('model', 'bulbul:v4-flash');
      const ws = await openSocket(url.toString(), options.apiKey);
      ws.send(
        JSON.stringify({
          type: 'config',
          data: {
            target_language_code: LANGUAGE_CODE[language],
            language_code: LANGUAGE_CODE[language],
            speaker: options.voices?.[voice] ?? DEFAULT_VOICES[voice],
            output_audio_codec: 'mulaw',
            speech_sample_rate: 8000,
            send_completion_event: true,
          },
        }),
      );
      // Sentences are spoken one at a time, in order.
      let current: {
        onAudio: (b64: string) => void;
        cancelled: () => boolean;
        done: () => void;
      } | null = null;
      let chain: Promise<void> = Promise.resolve();
      ws.on('message', (raw) => {
        let msg: { type?: string; data?: { audio?: string; event_type?: string } };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (!current) return;
        if (msg.type === 'audio' && msg.data?.audio) {
          if (!current.cancelled()) current.onAudio(msg.data.audio);
        } else if (msg.type === 'event' && msg.data?.event_type === 'final') {
          const finish = current.done;
          current = null;
          finish();
        }
      });
      return {
        say(text, onAudio, isCancelled) {
          const run = () =>
            new Promise<void>((resolve) => {
              if (isCancelled() || ws.readyState !== WebSocket.OPEN) return resolve();
              const timer = setTimeout(() => {
                current = null;
                resolve();
              }, 15_000);
              current = {
                onAudio,
                cancelled: isCancelled,
                done: () => {
                  clearTimeout(timer);
                  resolve();
                },
              };
              ws.send(JSON.stringify({ type: 'text', data: { text } }));
              ws.send(JSON.stringify({ type: 'flush' }));
            });
          chain = chain.then(run, run);
          return chain;
        },
        close() {
          ws.close();
        },
      };
    },
  };
}
