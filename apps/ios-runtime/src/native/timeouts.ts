// Most actions answer at once. Network-bound ones get longer by default so a
// call the shell is still working on (it allows a model 60 s and translates in
// several batches) is not reported as failed; a caller can pass its own limit.
export const DEFAULT_TIMEOUT_MS = 15_000;

export function defaultTimeoutFor(action: string): number {
  if (action.startsWith('ai.') || action === 'rss.summarize' || action === 'rss.translate') return 120_000;
  if (action === 'rss.refresh' || action === 'rss.add' || action === 'sync.now' || action === 'sync.test') return 60_000;
  return DEFAULT_TIMEOUT_MS;
}
