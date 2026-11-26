import Anthropic from '@anthropic-ai/sdk';
import { createSql } from '@agex/db';
import { createLogger, parseEnv } from '@agex/shared';
import { createClaudeBrain } from './claude';
import { voiceEnvSchema } from './env';
import { createSarvamStt, createSarvamTts } from './sarvam';
import { createVoiceServer } from './server';
import { createCallStore } from './store';

const env = parseEnv(voiceEnvSchema);
const log = createLogger('voice', env.LOG_LEVEL);
const sql = createSql(env.DATABASE_URL, { appName: 'agex-voice', max: 5 });
const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20_000 });
const sarvam = {
  apiKey: env.SARVAM_API_KEY,
  voices: { female: env.SARVAM_VOICE_FEMALE, male: env.SARVAM_VOICE_MALE },
};

const { server, activeCalls } = createVoiceServer({
  sql,
  streamSecret: env.VOICE_STREAM_SECRET,
  stt: createSarvamStt(sarvam),
  tts: createSarvamTts({
    ...sarvam,
    voices: Object.fromEntries(Object.entries(sarvam.voices).filter(([, v]) => v)),
  }),
  store: createCallStore(sql),
  brainFor: ({ systemPrompt, callContext, onUsage }) =>
    createClaudeBrain({
      client: anthropic,
      systemPrompt,
      callContext,
      onUsage: (usage, model) => onUsage({ ...usage, model }),
    }),
  log,
  maxCallSeconds: env.VOICE_MAX_CALL_SECONDS,
});

server.listen(env.VOICE_PORT, env.VOICE_HOST, () => {
  log.info({ port: env.VOICE_PORT, version: env.APP_VERSION }, 'voice gateway started');
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  // Let live calls finish (up to the deploy's grace period) before closing.
  log.info({ signal, activeCalls: activeCalls() }, 'shutting down');
  server.close();
  const deadline = Date.now() + 25_000;
  while (activeCalls() > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
