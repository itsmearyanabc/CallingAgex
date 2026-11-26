import { createServer, type Server } from 'node:http';
import type { Sql } from '@agex/db';
import { verifyVoiceStreamToken } from '@agex/providers';
import { WebSocketServer } from 'ws';
import type { Brain, SpeechToText, TextToSpeech } from './adapters';
import { buildCallContext, buildSystemPrompt, openingLine } from './prompt';
import { CallSession, newUsage, type CallStore, type SessionDeps } from './session';
import { loadCall, type LoadedCall } from './store';

/** Token counts from one model response (plus which model produced them). */
export interface TokenUsage {
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export interface VoiceServerOptions {
  sql: Sql;
  streamSecret: string;
  stt: SpeechToText;
  tts: TextToSpeech;
  store: CallStore;
  /** A fresh conversation model per call. */
  brainFor: (input: {
    systemPrompt: string;
    callContext: string;
    call: LoadedCall;
    /** Adds the model's token usage to the call's usage. */
    onUsage: (u: TokenUsage) => void;
  }) => Brain;
  log: SessionDeps['log'];
  maxCallSeconds?: number;
  idleMs?: number;
}

/**
 * The voice gateway: the phone network opens a WebSocket per answered call
 * (/voice/stream?vc=<call id>&t=<signed token>), and we run the conversation on it.
 */
export function createVoiceServer(options: VoiceServerOptions): {
  server: Server;
  activeCalls: () => number;
} {
  const sessions = new Set<CallSession>();
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/voice/health')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', service: 'voice', active_calls: sessions.size }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', 'http://voice.local');
    const vc = url.searchParams.get('vc') ?? '';
    const token = url.searchParams.get('t') ?? '';
    if (
      url.pathname !== '/voice/stream' ||
      !/^[0-9a-f-]{36}$/i.test(vc) ||
      !verifyVoiceStreamToken(options.streamSecret, vc, token)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Buffer phone messages until the session is ready (speech services connecting).
      const early: string[] = [];
      let session: CallSession | null = null;
      ws.on('message', (data) => {
        const text = data.toString();
        if (session) session.handle(text);
        else early.push(text);
      });
      ws.on('close', () => {
        if (session) {
          sessions.delete(session);
          void session.finish('phone stream closed');
        }
      });
      void (async () => {
        try {
          const call = await loadCall(options.sql, vc);
          if (!call) {
            options.log.warn({ call: vc }, 'stream for a call that is not live');
            ws.close(1008, 'call not active');
            return;
          }
          const usage = newUsage();
          const brain = options.brainFor({
            systemPrompt: buildSystemPrompt(call.config),
            callContext: buildCallContext(call.vars),
            call,
            onUsage: (u) => {
              usage.model = u.model;
              usage.llm_input_tokens += u.input_tokens;
              usage.llm_output_tokens += u.output_tokens;
              usage.llm_cache_read_tokens += u.cache_read_input_tokens ?? 0;
              usage.llm_cache_write_tokens += u.cache_creation_input_tokens ?? 0;
            },
          });
          const s = new CallSession(
            ws,
            {
              voiceCallId: vc,
              config: call.config,
              opening: openingLine(call.config, call.vars),
              maxSeconds: options.maxCallSeconds ?? 600,
            },
            {
              stt: options.stt,
              tts: options.tts,
              brain,
              store: options.store,
              log: options.log,
              idleMs: options.idleMs,
              usage,
            },
          );
          await s.begin();
          session = s;
          sessions.add(s);
          options.log.info({ call: vc }, 'call connected to the voice agent');
          for (const m of early.splice(0)) s.handle(m);
          if (ws.readyState !== 1) void s.finish('phone stream closed early');
        } catch (err) {
          options.log.error({ err, call: vc }, 'could not start the voice session');
          ws.close(1011, 'session failed');
        }
      })();
    });
  });

  return { server, activeCalls: () => sessions.size };
}
