/**
 * Stops every server, whatever happens to the others, and reports every one that did not stop. A server that is
 * not stopped is a process and a directory left behind, so one failing must not keep the next from being tried.
 */
export async function stopAll(servers: readonly ({ stop(): Promise<void> } | undefined)[]): Promise<void> {
  const list = servers.filter((server): server is { stop(): Promise<void> } => server !== undefined);
  const results = await Promise.allSettled(list.map((server) => server.stop()));
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason as Error] : []));
  if (errors.length > 0) {
    throw new AggregateError(errors, `${errors.length} of ${list.length} disposable servers were not removed: ${errors.map((e) => e.message).join(' | ')}`);
  }
}
