// One queue per background worker. A ticket covers the entire response body.
export function createReadQueue() {
  const waiting = new Map<() => void, 'stack' | 'graphql'>();
  const starts: number[] = [];
  let active = 0;
  let activeStacks = 0;
  let wake: number | undefined;

  function nextEligible() {
    // Slow stack navigation must leave one slot for approval checks.
    for (const [grant, kind] of waiting) {
      if (kind !== 'stack' || activeStacks < 3) return grant;
    }
  }

  function drain() {
    clearTimeout(wake);
    while (active < 4 && waiting.size) {
      const now = Date.now();
      while (starts.length && starts[0] <= now - 1000) starts.shift();
      if (starts.length >= 10) {
        wake = setTimeout(drain, starts[0] + 1000 - now);
        return;
      }
      const next = nextEligible();
      if (!next) return;
      waiting.delete(next);
      starts.push(now);
      active++;
      next();
    }
  }

  return function acquire(
    signal: AbortSignal,
    kind: 'stack' | 'graphql' = 'graphql',
  ): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      function cancel() {
        waiting.delete(grant);
        reject(signal.reason);
      }
      function grant() {
        if (kind === 'stack') activeStacks++;
        signal.removeEventListener('abort', cancel);
        resolve(() => {
          if (kind === 'stack') activeStacks--;
          active--;
          drain();
        });
      }
      signal.addEventListener('abort', cancel, {once: true});
      waiting.set(grant, kind);
      drain();
    });
  };
}
