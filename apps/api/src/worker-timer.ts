/**
 * Runs `work` now and then every `everyMs`, never twice at once: a turn that comes while the last run is still going is
 * skipped and reported with the number of turns skipped in a row. `work` must not throw. The returned function ends the
 * timer and waits for the run that is going on.
 */
export function startRepeating(work: () => Promise<void>, everyMs: number, onSkipped: (inARow: number) => void = () => undefined): () => Promise<void> {
  let running: Promise<void> | undefined;
  let skipped = 0;
  const turn = () => {
    if (running) return onSkipped(++skipped);
    skipped = 0;
    running = work().finally(() => (running = undefined));
  };
  turn();
  const timer = setInterval(turn, everyMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
