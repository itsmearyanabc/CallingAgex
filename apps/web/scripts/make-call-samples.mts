/**
 * Renders the website's sample calls (src/lib/call-samples.ts) to audio clips:
 * public/samples/<id>/<n>.mp3, one per line, plus public/samples/manifest.json (durations).
 *
 *   pnpm --filter @agex/web samples              # our product voices (needs SARVAM_API_KEY)
 *   pnpm --filter @agex/web samples -- --local   # placeholder voices from macOS `say`
 *
 * Needs ffmpeg. The product voices are the same ones live calls use, so the samples sound like
 * the real thing; the local voices are only for previewing the page.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALL_SAMPLES, type CallSample, type SampleLine } from '../src/lib/call-samples.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../public/samples');
const local = process.argv.includes('--local');
const work = mkdtempSync(path.join(tmpdir(), 'samples-'));

/** Product voices (same defaults as the voice gateway). */
const SARVAM_VOICES = {
  female: process.env.SARVAM_VOICE_FEMALE || 'simran_hi_assistant',
  male: process.env.SARVAM_VOICE_MALE || 'shubh_hi_customer',
};
/** Customers get a different voice from the agent. */
const SARVAM_CUSTOMER_VOICES = {
  female: process.env.SARVAM_SAMPLE_CUSTOMER_FEMALE || SARVAM_VOICES.female,
  male: process.env.SARVAM_SAMPLE_CUSTOMER_MALE || SARVAM_VOICES.male,
};

const isHindiScript = (s: string) => /[ऀ-ॿ]/.test(s);

function localVoice(sample: CallSample, line: SampleLine): string {
  const text = line.speak ?? line.text;
  if (isHindiScript(text)) return 'Lekha';
  const gender = sample.voices[line.who === 'agent' ? 'agent' : 'customer'];
  if (gender === 'female') return 'Tara';
  return line.who === 'agent' ? 'Aman' : 'Rishi';
}

async function sarvamWav(sample: CallSample, line: SampleLine, file: string) {
  const key = process.env.SARVAM_API_KEY;
  if (!key) throw new Error('Set SARVAM_API_KEY, or pass --local for placeholder voices.');
  const gender = sample.voices[line.who === 'agent' ? 'agent' : 'customer'];
  const speaker = (line.who === 'agent' ? SARVAM_VOICES : SARVAM_CUSTOMER_VOICES)[gender];
  const res = await fetch('https://api.sarvam.ai/text-to-speech', {
    method: 'POST',
    headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      text: line.speak ?? line.text,
      target_language_code: sample.language === 'English' ? 'en-IN' : 'hi-IN',
      speaker,
      model: process.env.SARVAM_TTS_MODEL || 'bulbul:v4-flash',
      speech_sample_rate: 24000,
    }),
  });
  if (!res.ok) throw new Error(`speech service ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { audios?: string[] };
  if (!body.audios?.length) throw new Error('speech service returned no audio');
  writeFileSync(file, Buffer.concat(body.audios.map((a) => Buffer.from(a, 'base64'))));
}

function duration(file: string): number {
  const s = execFileSync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    file,
  ]).toString();
  return Math.round(Number(s) * 1000) / 1000;
}

const manifest: Record<string, number[]> = {};
try {
  for (const sample of CALL_SAMPLES) {
    const dir = path.join(out, sample.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const voices = sample.lines.map((l) => localVoice(sample, l));
    manifest[sample.id] = [];
    for (const [i, line] of sample.lines.entries()) {
      const raw = path.join(work, `${sample.id}-${i}.${local ? 'aiff' : 'wav'}`);
      if (local) {
        execFileSync('say', ['-v', voices[i]!, '-o', raw, line.speak ?? line.text]);
      } else {
        await sarvamWav(sample, line, raw);
      }
      // When agent and customer share a local voice, lower the customer's pitch a little.
      const sameVoice =
        local &&
        line.who === 'customer' &&
        voices.some((v, j) => v === voices[i] && sample.lines[j]!.who === 'agent');
      const filters = [
        ...(sameVoice ? ['asetrate=22050*0.88', 'aresample=22050', 'atempo=1.136'] : []),
        'loudnorm=I=-18:TP=-2',
      ].join(',');
      const mp3 = path.join(dir, `${i}.mp3`);
      execFileSync('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-i',
        raw,
        '-af',
        filters,
        '-ac',
        '1',
        '-ar',
        '22050',
        '-codec:a',
        'libmp3lame',
        '-b:a',
        '48k',
        mp3,
      ]);
      manifest[sample.id]!.push(duration(mp3));
      process.stdout.write('.');
    }
  }
  writeFileSync(
    path.join(out, 'manifest.json'),
    `${JSON.stringify({ voices: local ? 'local' : 'product', durations: manifest }, null, 2)}\n`,
  );
  process.stdout.write(`\nWrote ${Object.keys(manifest).length} samples to public/samples\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
