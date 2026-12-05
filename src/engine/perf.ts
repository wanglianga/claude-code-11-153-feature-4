/** Wall-clock helper usable in the browser and in Node tests. */
export const performance: { now(): number } =
  typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function'
    ? globalThis.performance
    : { now: () => Date.now() };
