'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CALL_SAMPLES, type CallSample } from '@/lib/call-samples';

const GAP_MS = 350;
const BARS = 56;

/** Deterministic "resting" waveform so every sample has its own shape before it plays. */
function restingBars(seed: string): number[] {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return Array.from({ length: BARS }, (_, i) => {
    h = (h * 1103515245 + 12345) >>> 0;
    const envelope = 0.35 + 0.65 * Math.sin((Math.PI * (i + 1)) / (BARS + 1));
    return 0.12 + ((h % 1000) / 1000) * 0.55 * envelope;
  });
}

let durationsPromise: Promise<Record<string, number[]>> | null = null;
function loadDurations() {
  durationsPromise ??= fetch('/samples/manifest.json')
    .then((r) => r.json() as Promise<{ durations: Record<string, number[]> }>)
    .then((m) => m.durations)
    .catch(() => ({}));
  return durationsPromise;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Plays a sample call: the waveform moves with the voice, and the transcript lights up word by
 * word as it is spoken. The whole transcript stays readable without playing anything.
 */
export function CallPlayer({ sample, compact = false }: { sample: CallSample; compact?: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [durations, setDurations] = useState<number[]>([]);
  const [playing, setPlaying] = useState(false);
  const [line, setLine] = useState(-1); // -1: not started
  const [progress, setProgress] = useState(0); // within the current line, 0–1
  const [done, setDone] = useState(false);
  const resting = useRef(restingBars(sample.id));
  const lineRef = useRef(-1);
  const playLineRef = useRef<(i: number) => void>(() => undefined);

  useEffect(() => {
    void loadDurations().then((d) => setDurations(d[sample.id] ?? []));
  }, [sample.id]);

  const total =
    durations.reduce((a, b) => a + b, 0) + (GAP_MS / 1000) * Math.max(0, durations.length - 1);
  const elapsed =
    line < 0
      ? 0
      : durations.slice(0, line).reduce((a, b) => a + b, 0) +
        (GAP_MS / 1000) * line +
        (durations[line] ?? 0) * progress;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const styles = getComputedStyle(canvas);
    const agent = styles.getPropertyValue('--accent').trim() || '#ef5a29';
    const customer = styles.getPropertyValue('--highlight').trim() || '#f7c84b';
    const idle = styles.getPropertyValue('--border-strong').trim() || '#d8d4ca';
    let levels = resting.current;
    const analyser = analyserRef.current;
    if (analyser && playing) {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data);
      const step = Math.floor(data.length / 2 / BARS) || 1;
      levels = Array.from({ length: BARS }, (_, i) => {
        // Mirror the low (voice) frequencies outwards from the centre.
        const k = Math.abs(i - BARS / 2) * step * 2;
        return Math.max(0.06, (data[k] ?? 0) / 255);
      });
    }
    const who = line >= 0 ? sample.lines[line]?.who : undefined;
    const colour = playing ? (who === 'customer' ? customer : agent) : idle;
    const bw = w / BARS;
    levels.forEach((v, i) => {
      const bh = Math.max(3, v * h * 0.9);
      g.fillStyle = colour;
      g.beginPath();
      g.roundRect(i * bw + bw * 0.22, (h - bh) / 2, bw * 0.56, bh, 2);
      g.fill();
    });
    if (playing) rafRef.current = requestAnimationFrame(draw);
  }, [line, playing, sample]);

  useEffect(() => {
    draw();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [draw]);

  const stop = useCallback(() => {
    audioRef.current?.pause();
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setPlaying(false);
  }, []);

  // Another player started: pause this one.
  useEffect(() => {
    const onOther = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== sample.id) stop();
    };
    window.addEventListener('ca-sample-play', onOther);
    return () => {
      window.removeEventListener('ca-sample-play', onOther);
      stop();
    };
  }, [sample.id, stop]);

  const playLine = useCallback(
    (i: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      if (i >= sample.lines.length) {
        setPlaying(false);
        setDone(true);
        lineRef.current = sample.lines.length - 1;
        setLine(sample.lines.length - 1);
        setProgress(1);
        return;
      }
      lineRef.current = i;
      setLine(i);
      setProgress(0);
      audio.src = `/samples/${sample.id}/${i}.mp3`;
      void audio.play().catch(() => setPlaying(false));
    },
    [sample],
  );
  playLineRef.current = playLine;

  const ensureAudio = () => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.addEventListener('timeupdate', () => {
      if (audio.duration) setProgress(Math.min(1, audio.currentTime / audio.duration));
    });
    audio.addEventListener('ended', () => {
      setProgress(1);
      timerRef.current = window.setTimeout(() => playLineRef.current(lineRef.current + 1), GAP_MS);
    });
    audioRef.current = audio;
    try {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      ctxRef.current = ctx;
      analyserRef.current = analyser;
    } catch {
      // No Web Audio: the call still plays, with a resting waveform.
    }
    return audio;
  };

  const toggle = () => {
    if (playing) {
      stop();
      return;
    }
    const audio = ensureAudio();
    void ctxRef.current?.resume();
    window.dispatchEvent(new CustomEvent('ca-sample-play', { detail: sample.id }));
    setPlaying(true);
    if (done || line < 0) {
      setDone(false);
      playLine(0);
    } else if (audio.src && progress < 1) {
      void audio.play();
    } else {
      playLine(line + 1);
    }
  };

  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
    if (el && scrollRef.current) {
      const box = scrollRef.current;
      box.scrollTo({
        top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2,
        behavior: 'smooth',
      });
    }
  }, [line]);

  return (
    <div className={`call-player ${compact ? 'compact' : ''}`}>
      <div className="call-player-head">
        <span className="call-player-label">
          <span className={`live-dot ${playing ? 'on' : ''}`} aria-hidden="true" />
          {sample.title} · {sample.language}
        </span>
        <span className="call-player-time mono">
          {fmt(elapsed)} / {total ? fmt(total) : '–:––'}
        </span>
      </div>
      <div className="call-player-wave">
        <canvas ref={canvasRef} aria-hidden="true" />
        <button
          type="button"
          className="call-player-play"
          onClick={toggle}
          aria-label={
            playing
              ? `Pause the ${sample.title.toLowerCase()} call`
              : `Play the ${sample.title.toLowerCase()} call`
          }
        >
          {playing ? (
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
              <rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
            </svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"
                fill="currentColor"
              />
            </svg>
          )}
        </button>
        {!playing && line < 0 ? (
          <span className="call-player-hint small">Listen to the call</span>
        ) : null}
      </div>
      <p className="sr-only">{sample.about}</p>
      <div className="call-player-lines" ref={scrollRef}>
        {sample.lines.map((l, i) => {
          const words = l.text.split(' ');
          const lit =
            i < line || done ? words.length : i === line ? Math.ceil(words.length * progress) : 0;
          return (
            <div
              key={i}
              data-line={i}
              className={`call-line ${l.who} ${i === line && playing ? 'current' : ''}`}
            >
              <span className="call-line-who mono">
                {l.who === 'agent' ? 'agent ›' : 'caller ›'}
              </span>
              <span>
                {words.map((word, k) => (
                  <span key={k} className={k < lit ? 'lit' : 'unlit'}>
                    {word}{' '}
                  </span>
                ))}
              </span>
            </div>
          );
        })}
      </div>
      <div className={`call-player-result small ${done ? 'show' : ''}`}>
        <span className="mono">recorded ›</span> {sample.result}
      </div>
    </div>
  );
}

/** All sample calls, with a tab per use case. */
export function CallSamples() {
  const [active, setActive] = useState(CALL_SAMPLES[0]!.id);
  const sample = CALL_SAMPLES.find((s) => s.id === active) ?? CALL_SAMPLES[0]!;
  return (
    <div className="call-samples">
      <div className="call-samples-tabs" role="tablist" aria-label="Sample calls">
        {CALL_SAMPLES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={s.id === active}
            className={`chip ${s.id === active ? 'active' : ''}`}
            onClick={() => setActive(s.id)}
          >
            <strong>{s.title}</strong>
            <span className="small muted">
              {s.industry} · {s.language}
            </span>
          </button>
        ))}
      </div>
      <div role="tabpanel" className="call-samples-panel">
        <p className="muted">{sample.about}</p>
        <CallPlayer key={sample.id} sample={sample} />
      </div>
    </div>
  );
}
