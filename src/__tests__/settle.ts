/** Counts settled queue items so a test can await "n items done" instead of sleeping. One per service. */
export function settleCounter() {
  let count = 0;
  let waiters: { n: number; resolve: () => void }[] = [];
  return {
    /** Resolves once n items in total have settled (saved and refreshed), however slow the machine is. */
    settled: (n: number) =>
      count >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve })),
    onSettled: () => {
      count++;
      for (const w of waiters) if (count >= w.n) w.resolve();
      waiters = waiters.filter((w) => count < w.n);
    },
  };
}
