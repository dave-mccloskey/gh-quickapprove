// One queue per background worker. A ticket covers the entire response body.
export function createReadQueue() {
  const waiting = new Set<() => void>();
  const starts: number[] = [];
  let active = 0;
  let wake: number | undefined;

  function drain() {
    clearTimeout(wake);
    while (active < 4 && waiting.size) {
      const now = Date.now();
      while (starts.length && starts[0] <= now - 1000) starts.shift();
      if (starts.length >= 10) {
        wake = setTimeout(drain, starts[0] + 1000 - now);
        return;
      }
      const next = waiting.values().next().value;
      if (!next) return;
      waiting.delete(next);
      starts.push(now);
      active++;
      next();
    }
  }

  return function acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      function cancel() {
        waiting.delete(grant);
        reject(signal.reason);
      }
      function grant() {
        signal.removeEventListener('abort', cancel);
        resolve(() => {
          active--;
          drain();
        });
      }
      signal.addEventListener('abort', cancel, {once: true});
      waiting.add(grant);
      drain();
    });
  };
}
