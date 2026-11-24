export interface HeartbeatLogger {
  error(obj: object, message: string): void;
}

export interface Heartbeat {
  stop(): void;
}

/**
 * Calls `beat` immediately and then every `intervalMs`. A failed beat is logged and never
 * stops the loop; the API's readiness check notices if beats stop arriving.
 */
export function startHeartbeat(options: {
  beat: () => Promise<void>;
  intervalMs: number;
  log: HeartbeatLogger;
}): Heartbeat {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const tick = async (): Promise<void> => {
    try {
      await options.beat();
    } catch (err) {
      options.log.error({ err }, 'heartbeat failed');
    }
    if (!stopped) {
      timer = setTimeout(() => void tick(), options.intervalMs);
    }
  };

  void tick();

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
