/** Cross-cutting UI helpers: numeric formatting and cell styling. */

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('zh-CN');
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 0.05) return '<0.1 ms';
  return `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
}

export function shortId(id: string, keep = 14): string {
  return id.length <= keep ? id : `${id.slice(0, keep)}…`;
}

/** Debounce helper for drag-driven callbacks. */
export function rafThrottle<T extends (...args: never[]) => void>(fn: T): T {
  let queued = false;
  let lastArgs: Parameters<T> | null = null;
  const run = () => {
    queued = false;
    if (lastArgs) fn(...(lastArgs as never[]));
    lastArgs = null;
  };
  return ((...args: Parameters<T>) => {
    lastArgs = args;
    if (!queued) {
      queued = true;
      requestAnimationFrame(run);
    }
  }) as T;
}
