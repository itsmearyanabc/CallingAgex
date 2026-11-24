import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHeartbeat } from './heartbeat';

afterEach(() => {
  vi.useRealTimers();
});

describe('startHeartbeat', () => {
  it('beats immediately and then on every interval', async () => {
    vi.useFakeTimers();
    const beat = vi.fn(async () => {});
    const hb = startHeartbeat({ beat, intervalMs: 1000, log: { error: vi.fn() } });

    await vi.advanceTimersByTimeAsync(0);
    expect(beat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(beat).toHaveBeenCalledTimes(4);

    hb.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(beat).toHaveBeenCalledTimes(4);
  });

  it('keeps beating after a failure and logs it', async () => {
    vi.useFakeTimers();
    const error = vi.fn();
    const beat = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue(undefined);
    const hb = startHeartbeat({ beat, intervalMs: 1000, log: { error } });

    await vi.advanceTimersByTimeAsync(1000);
    expect(error).toHaveBeenCalledTimes(1);
    expect(beat).toHaveBeenCalledTimes(2);
    hb.stop();
  });
});
